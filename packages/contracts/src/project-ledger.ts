import { z } from 'zod'
import { CostBases, costBasisSchema } from './answer-evidence.js'
import { providerUsageSchema } from './provider-batch.js'
import { runTriggerSchema } from './run.js'

/**
 * Durable project ledger for billable provider attempts (#1568, epic #1567).
 *
 * One provider attempt is the unit of cost accounting. Every producer records
 * its attempts here and every financial read sums from here, so reported
 * charges, estimates, reservations and unknown costs stay distinct and a
 * receipt always supersedes the estimate it settles.
 *
 * Money is integer micro-USD (1 USD = 1,000,000), as everywhere in Canonry
 * (`money.ts`). An unknown cost is null, never zero: a provider-confirmed
 * zero is a reported amount of 0, and the two read back differently.
 */

/** Where the money for an attempt comes from. */
export const projectLedgerFundingSourceSchema = z.enum(['project-budget', 'subscription', 'install'])
export type ProjectLedgerFundingSource = z.infer<typeof projectLedgerFundingSourceSchema>
export const ProjectLedgerFundingSources = projectLedgerFundingSourceSchema.enum

/**
 * What the attempt did. The producers in #1569-#1571 record these; API, CLI
 * and MCP exposure is #1574's job and adds no feature here.
 */
export const projectLedgerFeatureSchema = z.enum([
  'sweep',
  'fill',
  'batch',
  'paid-probe',
  'aero',
  'sentiment',
  'content-generation',
  'research',
  'discovery',
  'query-generation',
  'paid-enrichment',
])
export type ProjectLedgerFeature = z.infer<typeof projectLedgerFeatureSchema>
export const ProjectLedgerFeatures = projectLedgerFeatureSchema.enum

/**
 * How complete the cost picture of one attempt is. `full` means the amount
 * covers the whole attempt; `partial` means only part of it is priced;
 * `unknown` means nothing about its cost is known at all. An unknown cost
 * always has unknown coverage, and a reported or estimated cost is never
 * unknown-covered — the refine on `projectLedgerCostSchema` enforces both.
 */
export const projectLedgerCostCoverageSchema = z.enum(['full', 'partial', 'unknown'])
export type ProjectLedgerCostCoverage = z.infer<typeof projectLedgerCostCoverageSchema>
export const ProjectLedgerCostCoverages = projectLedgerCostCoverageSchema.enum

/** Where the price of an attempt came from: the built-in table, an operator override, or null when unpriced. */
export const projectLedgerPriceSourceSchema = z.union([z.enum(['default', 'override']), z.null()])
export type ProjectLedgerPriceSource = z.infer<typeof projectLedgerPriceSourceSchema>

/**
 * One attempt's current cost. `basis` reuses `CostBasis` (`answer-evidence.ts`):
 * `reported` is the provider's own figure, `estimated` is Canonry's priced
 * guess, `unknown` means no figure exists. The refine keeps the two unknown
 * readings together: unknown ⟺ no amount ⟺ unknown coverage.
 */
export const projectLedgerCostSchema = z.object({
  basis: costBasisSchema,
  amountMicros: z.number().int().nonnegative().nullable(),
  coverage: projectLedgerCostCoverageSchema,
}).refine(
  (cost) => (cost.basis === CostBases.unknown) === (cost.amountMicros === null),
  { message: 'An unknown cost has no amount; a reported or estimated cost always has one' },
).refine(
  (cost) => (cost.basis === CostBases.unknown) === (cost.coverage === ProjectLedgerCostCoverages.unknown),
  { message: 'An unknown cost has unknown coverage; a reported or estimated cost is fully or partially covered' },
)
export type ProjectLedgerCost = z.infer<typeof projectLedgerCostSchema>

/**
 * One ledger attempt, as stored. `projectId` is null for install work with no
 * project; it is an immutable id, never a name, so a project recreated under
 * the same name gets a new id and the old rows stay with the old one.
 *
 * `estimatedCostMicros` is the original estimate, preserved when a receipt
 * supersedes it; `receiptCostMicros` is the final receipt. `cost` is the
 * current state: the estimate before settlement, the receipt after it.
 * `reservedMicros` is the outstanding hold this attempt still carries; settling
 * consumes it, so a settled attempt always reads zero here.
 */
export const projectLedgerAttemptSchema = z.object({
  id: z.string(),
  projectId: z.string().nullable(),
  fundingSource: projectLedgerFundingSourceSchema,
  feature: projectLedgerFeatureSchema,
  trigger: runTriggerSchema,
  provider: z.string().min(1),
  model: z.string().min(1),
  attemptedAt: z.string(),
  units: providerUsageSchema,
  currency: z.literal('USD'),
  priceSource: projectLedgerPriceSourceSchema,
  cost: projectLedgerCostSchema,
  estimatedCostMicros: z.number().int().nonnegative().nullable(),
  receiptCostMicros: z.number().int().nonnegative().nullable(),
  receiptKey: z.string().nullable(),
  settledAt: z.string().nullable(),
  reservedMicros: z.number().int().nonnegative(),
  /** The first attempt this one retries; null on a first attempt. */
  retryOf: z.string().nullable(),
  /** Optimistic-concurrency counter: 1 at record time, +1 on every mutation. */
  revision: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
}).refine(
  (attempt) => attempt.receiptCostMicros === null
    || (attempt.settledAt !== null
      && attempt.cost.basis === CostBases.reported
      && attempt.cost.amountMicros === attempt.receiptCostMicros),
  { message: 'A receipt settles the attempt: it sets the reported cost to the receipt amount and records when it settled' },
).refine(
  (attempt) => attempt.settledAt === null || attempt.reservedMicros === 0,
  { message: 'Settling an attempt consumes its reservation' },
)
export type ProjectLedgerAttempt = z.infer<typeof projectLedgerAttemptSchema>

/**
 * What a project has spent, reserved, and left unknown. `totalMicros` is the
 * used figure from the epic's release acceptance: reported receipts plus
 * unsettled estimates only — a reservation is a liability, not spend, and an
 * unknown attempt contributes nothing to the total while marking coverage
 * partial. `coverage` is `full` when every attempt's cost is known,
 * `partial` when some is unknown or partly priced, and `unknown` when no
 * attempt has a known amount at all (zero attempts read `full`: nothing is
 * unmeasured).
 */
export const projectLedgerSummarySchema = z.object({
  projectId: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
  reportedMicros: z.number().int().nonnegative(),
  estimatedMicros: z.number().int().nonnegative(),
  reservedMicros: z.number().int().nonnegative(),
  unknownAttempts: z.number().int().nonnegative(),
  totalMicros: z.number().int().nonnegative(),
  coverage: projectLedgerCostCoverageSchema,
})
export type ProjectLedgerSummary = z.infer<typeof projectLedgerSummarySchema>
