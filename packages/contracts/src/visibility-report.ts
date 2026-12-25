import { z } from 'zod'
import { fraction } from './ratio-unit.js'

/**
 * Shared, stored-evidence visibility report.
 *
 * This is intentionally distinct from the older visibility-stats and
 * measurement-overview reads: one resolved selection owns every figure and
 * detail row in this response. A caller never recomputes a rate or joins a
 * drawer run onto an independently selected aggregate.
 */

export const visibilityReportModeSchema = z.enum(['auto', 'simple', 'advanced'])
export type VisibilityReportMode = z.output<typeof visibilityReportModeSchema>

export const visibilityReportResolvedModeSchema = z.enum(['simple', 'advanced'])
export type VisibilityReportResolvedMode = z.output<typeof visibilityReportResolvedModeSchema>

/** `all` requests three independent populations. Simple engine totals are separate. */
export const visibilityReportQueryClassSchema = z.enum(['branded', 'non-brand', 'unknown', 'all'])
export type VisibilityReportQueryClass = z.output<typeof visibilityReportQueryClassSchema>

export const visibilityReportPopulationClassSchema = z.enum(['branded', 'non-brand', 'unknown'])
export type VisibilityReportPopulationClass = z.output<typeof visibilityReportPopulationClassSchema>

export const visibilityReportScopeKindSchema = z.enum(['project', 'group', 'market', 'property'])
export type VisibilityReportScopeKind = z.output<typeof visibilityReportScopeKindSchema>

/** What an answer did with a mention or a citation since the compared sweep. */
export const visibilityReportQueryChangeSchema = z.enum(['lost', 'gained'])
export type VisibilityReportQueryChange = z.output<typeof visibilityReportQueryChangeSchema>

export const visibilityReportLocationSelectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }).strict(),
  z.object({ kind: z.literal('none') }).strict(),
  z.object({ kind: z.literal('exact'), value: z.string().trim().min(1) }).strict(),
])
export type VisibilityReportLocationSelection = z.output<typeof visibilityReportLocationSelectionSchema>

function locationSelection(value: string | undefined): VisibilityReportLocationSelection {
  if (value === undefined || value === '') return { kind: 'all' }
  const normalized = value.normalize('NFKC').trim()
  if (normalized === '') return { kind: 'all' }
  return normalized.toLocaleLowerCase('en') === 'none'
    ? { kind: 'none' }
    : { kind: 'exact', value: normalized }
}

const nonBlankIdSchema = z.string().trim().min(1)
const dateTimeSchema = z.string().datetime()

/**
 * URL query contract for the single report endpoint.
 *
 * `location=none` is intentionally separate from an omitted location (all
 * execution contexts). `runId` is only an input to this response and has no
 * UI-state meaning.
 */
const visibilityReportRequestShape = {
  mode: visibilityReportModeSchema.default('auto'),
  queryClass: visibilityReportQueryClassSchema.default('non-brand'),
  scope: visibilityReportScopeKindSchema.default('project'),
  scopeKey: nonBlankIdSchema.optional(),
  /** Exact frozen market refinement for a project, group, or Property selection. */
  marketKey: nonBlankIdSchema.optional(),
  provider: nonBlankIdSchema.optional(),
  /** Exact stored served-model identity. Null/absent model evidence never matches this filter. */
  model: nonBlankIdSchema.optional(),
  /** `none` means an explicit no-location execution; omit for all contexts. */
  location: z.string().trim().min(1).optional(),
  from: dateTimeSchema.optional(),
  to: dateTimeSchema.optional(),
  revision: z.number().int().positive().optional(),
  runId: nonBlankIdSchema.optional(),
  /** Optional bounded drill-in without changing the aggregate selection. */
  queryKey: nonBlankIdSchema.optional(),
  queryId: nonBlankIdSchema.optional(),
  /** List-only refinement: it never changes summary, trend, evidence, or competitor populations. */
  search: z.string().trim().min(1).optional(),
  /** List-only too: whole queries with an answer that lost or gained a signal. Empty without an available `comparison`. */
  change: visibilityReportQueryChangeSchema.optional(),
  /** Opaque, selection-bound pagination token issued by this endpoint. */
  cursor: nonBlankIdSchema.optional(),
  limit: z.number().int().min(1).max(100).default(50),
}

/** Plain serializable wire schema used by MCP and generated clients. */
export const visibilityReportRequestSchema = z.object(visibilityReportRequestShape).strict().superRefine((value, ctx) => {
  if (value.scope !== 'project' && value.scopeKey === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['scopeKey'],
      message: `scopeKey is required for ${value.scope} scope`,
    })
  }
  if (value.scope === 'project' && value.scopeKey !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['scopeKey'],
      message: 'scopeKey is not valid for project scope',
    })
  }
  if (value.scope === 'market' && value.marketKey !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['marketKey'],
      message: 'marketKey is not valid for market scope',
    })
  }
  if (value.from !== undefined && value.to !== undefined && value.from > value.to) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'to must be on or after from',
    })
  }
  if (value.queryKey !== undefined && value.queryId !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['queryId'],
      message: 'queryKey and queryId cannot both be supplied',
    })
  }
})

export type VisibilityReportRequest = z.output<typeof visibilityReportRequestSchema>

/**
 * Server-normalized query. Route code first converts URL number strings to the
 * plain request shape, then this transform makes no-location vs all explicit
 * for the frozen reader. Keep this separate from the MCP-facing schema.
 */
export const visibilityReportQuerySchema = visibilityReportRequestSchema.transform(value => ({
  ...value,
  location: locationSelection(value.location),
}))
export type VisibilityReportQuery = z.output<typeof visibilityReportQuerySchema>

/** A report rate always travels with its denominator. */
export const visibilityReportRateSchema = z.object({
  numerator: z.number().int().nonnegative().nullable(),
  denominator: z.number().int().nonnegative().nullable(),
  rate: fraction(z.number().min(0).max(1)).nullable(),
  /**
   * Why an unavailable rate is unavailable. `citation-not-measured`: every
   * answer came from an engine that returns no sources (a local model), so no
   * citation was observed, which is never a 0%. `name-unconfirmed`: every
   * answer was asked only for Properties without a name that counts as a
   * mention.
   */
  reason: z.enum(['no-population', 'incomplete', 'evidence-incomplete', 'identity-ambiguous', 'not-applicable', 'citation-not-measured', 'name-unconfirmed']).optional(),
  /**
   * Answers left out of a mention rate because they could not be tied to one
   * Property (`mentionUnavailableReason: 'identity-ambiguous'`), or were asked
   * only for Properties without a name that counts as a mention
   * (`'name-unconfirmed'`). They leave the numerator AND the denominator, so
   * they are never counted as not mentioned. Present only on an available rate
   * that left at least one answer out; absent means none were. When every
   * answer is left out the rate is unavailable instead, with reason
   * `name-unconfirmed` if all of them wait for a name and `identity-ambiguous`
   * otherwise.
   */
  unattributed: z.number().int().positive().optional(),
  /**
   * Saved answers left out of a citation rate because their source-link
   * capture was incomplete (`citationComplete: false`). They leave the
   * numerator AND the denominator: a link that was never read is not counted as
   * not cited, and a link that was read on such an answer is not counted as
   * cited either, since counting only those positives would bias the rate up.
   * Present only on an available rate that left at least one answer out;
   * absent means none were. When every answer is unchecked the rate is
   * unavailable with reason `evidence-incomplete`, and a missing answer (no
   * saved observation) still withholds the rate that way. Never beside
   * `unattributed`: one rate reads one signal. A Simple project's citation
   * state comes from stored cited domains, not URL capture, so its rates never
   * carry this field.
   */
  unchecked: z.number().int().positive().optional(),
  /**
   * Answers left out of a citation rate because their engine returns no
   * sources (a local model with no web access), so whether they cite a
   * Property was never measured. They leave the numerator AND the denominator
   * and are never counted as not cited. Present only on an available rate that
   * left at least one out; when every answer is such an answer the rate is
   * unavailable with reason `citation-not-measured`. May sit beside
   * `unchecked`, never beside `unattributed`.
   */
  citationNotMeasured: z.number().int().positive().optional(),
}).strict().superRefine((value, ctx) => {
  const unavailable = value.numerator === null || value.denominator === null || value.rate === null
  if (unavailable) {
    if (value.numerator !== null || value.denominator !== null || value.rate !== null || value.reason === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Unavailable rates require null values and a reason' })
    }
    if (value.unattributed !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['unattributed'], message: 'Only an available rate can leave answers out' })
    }
    if (value.unchecked !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['unchecked'], message: 'Only an available rate can leave answers out' })
    }
    if (value.citationNotMeasured !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['citationNotMeasured'], message: 'Only an available rate can leave answers out' })
    }
    return
  }
  if (value.reason !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Available rates cannot carry a reason' })
  }
  if (value.unattributed !== undefined && value.unchecked !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['unchecked'], message: 'A rate reads one signal: unattributed (mention) and unchecked (citation) cannot share it' })
  }
  if (value.unattributed !== undefined && value.citationNotMeasured !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['citationNotMeasured'], message: 'A rate reads one signal: unattributed (mention) and citationNotMeasured (citation) cannot share it' })
  }
  const { numerator, denominator } = value
  if (denominator === null || numerator === null) return
  if (denominator === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['denominator'], message: 'Available rates require a positive denominator' })
  }
  if (numerator > denominator) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['numerator'], message: 'Numerator cannot exceed denominator' })
  }
})
export type VisibilityReportRate = z.output<typeof visibilityReportRateSchema>

export const visibilityReportProvenanceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('frozen-simple'), definitionRevision: z.null() }).strict(),
  /** Historic simple rows had no frozen definition; never relabel them as frozen. */
  z.object({ kind: z.literal('legacy-simple'), definitionRevision: z.null() }).strict(),
  z.object({ kind: z.literal('frozen-advanced'), definitionRevision: z.number().int().positive() }).strict(),
  /** A schema-v1 Advanced revision has no assignment-class provenance this reader can safely reconstruct. */
  z.object({ kind: z.literal('unsupported-advanced-v1'), definitionRevision: z.number().int().positive() }).strict(),
])
export type VisibilityReportProvenance = z.output<typeof visibilityReportProvenanceSchema>

export const visibilityReportScopeOptionSchema = z.object({
  id: nonBlankIdSchema,
  label: z.string().trim().min(1),
  kind: visibilityReportScopeKindSchema,
  targetCount: z.number().int().nonnegative(),
  /** Group and Property membership is frozen and explicit; groups have zero or one id. */
  parentGroupIds: z.array(nonBlankIdSchema).optional(),
  /** Explicit frozen market links; absent for scopes without market metadata. */
  marketKeys: z.array(nonBlankIdSchema).optional(),
}).strict()
export type VisibilityReportScopeOption = z.output<typeof visibilityReportScopeOptionSchema>

export const visibilityReportModelOptionSchema = z.object({
  provider: nonBlankIdSchema,
  /** A concrete observed model only. Missing model evidence has no fabricated option. */
  model: nonBlankIdSchema,
}).strict()
export type VisibilityReportModelOption = z.output<typeof visibilityReportModelOptionSchema>

export const visibilityReportFilterOptionsSchema = z.object({
  providers: z.array(nonBlankIdSchema),
  models: z.array(visibilityReportModelOptionSchema),
  locations: z.array(visibilityReportLocationSelectionSchema),
}).strict()
export type VisibilityReportFilterOptions = z.output<typeof visibilityReportFilterOptionsSchema>

export const visibilityReportSummarySchema = z.object({
  queryCount: z.number().int().nonnegative(),
  answerCount: z.number().int().nonnegative(),
  mentionCoverage: visibilityReportRateSchema,
  citationCoverage: visibilityReportRateSchema,
  /** Distinct selected Properties named / distinct selected Properties eligible. */
  propertyReach: visibilityReportRateSchema,
  /**
   * Exhaustive Property outcome partition over the selected population. It is
   * computed over the full selection, never only the visible query page.
   */
  outcomes: z.object({
    bothSignals: z.number().int().nonnegative(),
    mentionedOnly: z.number().int().nonnegative(),
    citedOnly: z.number().int().nonnegative(),
    neither: z.number().int().nonnegative(),
    notMeasured: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }).strict().superRefine((value, ctx) => {
    if (value.bothSignals + value.mentionedOnly + value.citedOnly + value.neither + value.notMeasured !== value.total) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Outcome partition must sum to total' })
    }
  }),
  /**
   * Of `outcomes.notMeasured`, the Properties whose mention was measured and
   * whose citation is unknown only because an answer's source list was partly
   * saved (`unchecked`). It says why those Properties read not measured, and is
   * a subset, never an extra bucket. Present only when at least one is.
   */
  notMeasuredUnchecked: z.number().int().positive().optional(),
  /**
   * Of `outcomes.notMeasured`, the Properties whose mention was measured and
   * whose every answer came from an engine that returns no sources, so their
   * citation was never measured. Disjoint from `notMeasuredUnchecked`; a
   * subset, never an extra bucket. Present only when at least one is.
   */
  notMeasuredNoSources: z.number().int().positive().optional(),
  /**
   * Of `outcomes.notMeasured`, the Properties without a name that counts as a
   * mention, such as an imported one whose name lacks the brand, so no mention
   * of them was looked for. Disjoint from the two above; a subset, never an
   * extra bucket. Present only when at least one is.
   */
  notMeasuredUnconfirmed: z.number().int().positive().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.notMeasuredUnchecked !== undefined && value.notMeasuredUnchecked > value.outcomes.notMeasured) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['notMeasuredUnchecked'], message: 'notMeasuredUnchecked is a subset of outcomes.notMeasured' })
  }
  if ((value.notMeasuredUnchecked ?? 0) + (value.notMeasuredNoSources ?? 0) + (value.notMeasuredUnconfirmed ?? 0) > value.outcomes.notMeasured) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['notMeasuredNoSources'], message: 'notMeasuredUnchecked, notMeasuredNoSources and notMeasuredUnconfirmed are disjoint subsets of outcomes.notMeasured' })
  }
})
export type VisibilityReportSummary = z.output<typeof visibilityReportSummarySchema>

export const visibilityReportTrendPointSchema = z.object({
  runId: nonBlankIdSchema,
  createdAt: dateTimeSchema,
  revision: z.number().int().positive().nullable(),
  provenance: visibilityReportProvenanceSchema,
  queryCount: z.number().int().nonnegative(),
  answerCount: z.number().int().nonnegative(),
  mentionCoverage: visibilityReportRateSchema,
  citationCoverage: visibilityReportRateSchema,
  /** The boundary to the prior returned point; charts must break when this is not comparable. */
  continuity: z.object({
    state: z.enum(['first', 'comparable', 'definition-changed', 'model-changed', 'legacy-unknown']),
    comparedRunId: z.string().nullable(),
  }).strict(),
}).strict()
export type VisibilityReportTrendPoint = z.output<typeof visibilityReportTrendPointSchema>

export const visibilityReportQueryRowSchema = z.object({
  /** Exact observed answer IDs in this engine row; empty for unfilled slots. */
  sourceSnapshotIds: z.array(nonBlankIdSchema).default([]),
  queryKey: nonBlankIdSchema,
  queryId: z.string().nullable(),
  query: z.string(),
  provider: nonBlankIdSchema,
  /** Exact observed served-model identity; null means the provider did not disclose one. */
  model: z.string().nullable(),
  location: z.string().nullable(),
  targetKeys: z.array(nonBlankIdSchema),
  /** Frozen market memberships for standalone Property query grouping. */
  marketKeys: z.array(nonBlankIdSchema).optional(),
  answerCount: z.number().int().nonnegative(),
  mentionCoverage: visibilityReportRateSchema,
  citationCoverage: visibilityReportRateSchema,
  /**
   * Answers in this row whose source list was only partly saved, so they are in
   * neither side of `citationCoverage` (its `unchecked`, or the reason a
   * one-answer rate is unavailable). Their saved links still show what they
   * cited: `citedAnswers` of them cite one of the row's Properties, and
   * `citedTargetKeys` names which. That is evidence, never a rate. Absent when
   * every answer's sources were fully saved.
   */
  uncheckedSources: z.object({
    answers: z.number().int().positive(),
    citedAnswers: z.number().int().nonnegative(),
    citedTargetKeys: z.array(nonBlankIdSchema),
  }).strict().superRefine((value, ctx) => {
    if (value.citedAnswers > value.answers) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['citedAnswers'], message: 'citedAnswers cannot exceed answers' })
    }
    if ((value.citedAnswers === 0) !== (value.citedTargetKeys.length === 0)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['citedTargetKeys'], message: 'citedTargetKeys is empty exactly when no saved link cites a Property' })
    }
  }).optional(),
  /**
   * This row's answers that lost or gained a signal since the sweep that
   * `comparison` names. Only an answer that both sweeps measured can move.
   * Absent when none did, and without an available comparison.
   */
  changes: z.object({
    mentionsLost: z.number().int().nonnegative(),
    mentionsGained: z.number().int().nonnegative(),
    citationsLost: z.number().int().nonnegative(),
    citationsGained: z.number().int().nonnegative(),
  }).strict().optional(),
}).strict()
export type VisibilityReportQueryRow = z.output<typeof visibilityReportQueryRowSchema>

export const visibilityReportEvidenceRowSchema = z.object({
  answerId: nonBlankIdSchema,
  runId: nonBlankIdSchema,
  queryKey: nonBlankIdSchema,
  query: z.string(),
  provider: nonBlankIdSchema,
  model: z.string().nullable(),
  location: z.string().nullable(),
  targetKeys: z.array(nonBlankIdSchema),
  mentioned: z.boolean().nullable(),
  /** Why `mentioned` is null. `name-unconfirmed`: no Property the query was asked for has a name that counts as a mention. */
  mentionUnavailableReason: z.enum(['identity-ambiguous', 'name-unconfirmed']).optional(),
  cited: z.boolean().nullable(),
  /** Present when `cited` is null because the answer's engine returns no sources. */
  citationUnavailableReason: z.literal('citation-not-measured').optional(),
  /** Present only for a query-key detail reading; aggregate listings never return answer bodies. */
  answerText: z.string().nullable(),
  createdAt: dateTimeSchema,
  sources: z.array(z.string()),
  /** Names stored with this answer; they are observations, not denominator-bearing competitors. */
  observedCompetitors: z.array(nonBlankIdSchema),
}).strict()
export type VisibilityReportEvidenceRow = z.output<typeof visibilityReportEvidenceRowSchema>

export const visibilityReportCompetitorRowSchema = z.object({
  domain: nonBlankIdSchema,
  answerCount: z.number().int().nonnegative(),
  mentionCoverage: visibilityReportRateSchema,
  citationCoverage: visibilityReportRateSchema,
}).strict()
export type VisibilityReportCompetitorRow = z.output<typeof visibilityReportCompetitorRowSchema>

export const visibilityReportObservedCompetitorRowSchema = z.object({
  name: nonBlankIdSchema,
  answerCount: z.number().int().nonnegative(),
}).strict()
export type VisibilityReportObservedCompetitorRow = z.output<typeof visibilityReportObservedCompetitorRowSchema>

/** No frozen identity means competitor rows cannot safely be reconstructed. */
export const visibilityReportCompetitorAvailabilitySchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('available') }).strict(),
  z.object({ state: z.literal('unavailable'), reason: z.literal('frozen-competitor-identity-missing') }).strict(),
])
export type VisibilityReportCompetitorAvailability = z.output<typeof visibilityReportCompetitorAvailabilitySchema>

export const visibilityReportBreakdownRowSchema = z.object({
  id: nonBlankIdSchema,
  label: z.string().trim().min(1),
  queryCount: z.number().int().nonnegative(),
  mentionCoverage: visibilityReportRateSchema,
  citationCoverage: visibilityReportRateSchema,
}).strict()
export type VisibilityReportBreakdownRow = z.output<typeof visibilityReportBreakdownRowSchema>

/** Engine totals use the frozen answer slots in the requested population. */
export const visibilityReportProviderBreakdownSchema = z.object({
  provider: nonBlankIdSchema,
  queryCount: z.number().int().nonnegative(),
  answerCount: z.number().int().nonnegative(),
  mentionCoverage: visibilityReportRateSchema,
  citationCoverage: visibilityReportRateSchema,
}).strict()
export type VisibilityReportProviderBreakdown = z.output<typeof visibilityReportProviderBreakdownSchema>

/** Bounded detail rows. Cursors are opaque and bound to the resolved report selection. */
export function visibilityReportPageSchema<T extends z.ZodType>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    nextCursor: z.string().nullable(),
    total: z.number().int().nonnegative(),
  }).strict()
}

export const visibilityReportRateChangeUnavailableReasonSchema = z.enum([
  'current-unavailable',
  'previous-unavailable',
  'not-applicable',
])
export type VisibilityReportRateChangeUnavailableReason = z.output<typeof visibilityReportRateChangeUnavailableReasonSchema>
export const VisibilityReportRateChangeUnavailableReasons = visibilityReportRateChangeUnavailableReasonSchema.enum

/**
 * One headline rate's change since the previous comparable sweep. `delta` is
 * the server's own `current.rate - previous.rate`, never a display value; the
 * response refine checks it against the population's current summary.
 */
export const visibilityReportRateChangeSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('available'),
    previous: visibilityReportRateSchema,
    delta: fraction(z.number().min(-1).max(1)),
  }).strict(),
  z.object({
    state: z.literal('unavailable'),
    reason: visibilityReportRateChangeUnavailableReasonSchema,
  }).strict(),
])
export type VisibilityReportRateChange = z.output<typeof visibilityReportRateChangeSchema>

export const visibilityReportComparedRunSchema = z.object({
  id: nonBlankIdSchema,
  createdAt: dateTimeSchema,
  completedAt: dateTimeSchema.nullable(),
}).strict()
export type VisibilityReportComparedRun = z.output<typeof visibilityReportComparedRunSchema>

export const visibilityReportComparisonUnavailableReasonSchema = z.enum([
  'no-selected-run',
  'no-previous-run',
  'scoped-run',
  'partial-run',
  'definition-changed',
  'model-changed',
  'legacy-unknown',
])
export type VisibilityReportComparisonUnavailableReason = z.output<typeof visibilityReportComparisonUnavailableReasonSchema>
export const VisibilityReportComparisonUnavailableReasons = visibilityReportComparisonUnavailableReasonSchema.enum

/**
 * Change versus the previous eligible whole-project sweep, per query class
 * population and never pooled. An unavailable reason is not a zero change.
 */
export const visibilityReportComparisonSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('available'),
    previousRun: visibilityReportComparedRunSchema,
    mentionCoverage: visibilityReportRateChangeSchema,
    citationCoverage: visibilityReportRateChangeSchema,
    propertyReach: visibilityReportRateChangeSchema,
    /**
     * Queries with an answer that lost, or gained, a mention or a citation. One
     * query can be in both. They count the whole population, whatever part of
     * the list was asked for. Absent where the earlier definition lacks the
     * selected scope, and from servers that predate the fields.
     */
    queriesLost: z.number().int().nonnegative().optional(),
    queriesGained: z.number().int().nonnegative().optional(),
  }).strict(),
  z.object({
    state: z.literal('unavailable'),
    reason: visibilityReportComparisonUnavailableReasonSchema,
    previousRun: visibilityReportComparedRunSchema.nullable(),
  }).strict(),
])
export type VisibilityReportComparison = z.output<typeof visibilityReportComparisonSchema>

const visibilityReportMatchedCountsSchema = z.object({
  previous: z.number().int().nonnegative(),
  current: z.number().int().nonnegative(),
  total: z.number().int().positive(),
}).strict()

export const visibilityReportMatchedChangeUnavailableReasonSchema = z.enum(['no-previous-check', 'no-shared-answers'])
export type VisibilityReportMatchedChangeUnavailableReason = z.output<typeof visibilityReportMatchedChangeUnavailableReasonSchema>
export const VisibilityReportMatchedChangeUnavailableReasons = visibilityReportMatchedChangeUnavailableReasonSchema.enum

/**
 * A Simple project's change since its check before, on the answers both checks
 * have: the same query, engine and place. `comparison` needs an unchanged
 * setup, so one added query leaves it without a change. Here an answer that
 * only one of the two checks has is in neither side. Checks of one day count
 * once, as the dashboard draws them.
 */
export const visibilityReportMatchedChangeSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('available'),
    previousRun: visibilityReportComparedRunSchema,
    /** False when an engine gave some of these answers with another model than before. */
    sameModels: z.boolean(),
    /** Null when both checks measured this signal on none of the answers they share. */
    mentionCoverage: visibilityReportMatchedCountsSchema.nullable(),
    citationCoverage: visibilityReportMatchedCountsSchema.nullable(),
  }).strict(),
  z.object({
    state: z.literal('unavailable'),
    reason: visibilityReportMatchedChangeUnavailableReasonSchema,
    previousRun: visibilityReportComparedRunSchema.nullable(),
  }).strict(),
])
export type VisibilityReportMatchedChange = z.output<typeof visibilityReportMatchedChangeSchema>

export const visibilityReportPopulationSchema = z.object({
  queryClass: visibilityReportPopulationClassSchema,
  summary: visibilityReportSummarySchema,
  trend: z.array(visibilityReportTrendPointSchema),
  /** Optional: report builds and servers that predate the field omit it. */
  comparison: visibilityReportComparisonSchema.optional(),
  /** Simple projects only. Servers that predate the field omit it. */
  matchedChange: visibilityReportMatchedChangeSchema.optional(),
  queries: visibilityReportPageSchema(visibilityReportQueryRowSchema),
  evidence: visibilityReportPageSchema(visibilityReportEvidenceRowSchema),
  /** `items: []` alone means no measured competitors only when this is available. */
  competitorAvailability: visibilityReportCompetitorAvailabilitySchema,
  competitors: z.array(visibilityReportCompetitorRowSchema),
  /** Stored answer-level observations kept separate from frozen competitor rates. */
  observedCompetitors: z.array(visibilityReportObservedCompetitorRowSchema),
  breakdown: z.object({
    properties: z.array(visibilityReportBreakdownRowSchema),
    groups: z.array(visibilityReportBreakdownRowSchema),
    /** Optional only when reading a report saved by an older server. */
    providers: z.array(visibilityReportProviderBreakdownSchema).optional(),
  }).strict(),
}).strict()
export type VisibilityReportPopulation = z.output<typeof visibilityReportPopulationSchema>

export const visibilityReportMeasurementStateSchema = z.enum(['measured', 'not-measured', 'partial'])
export type VisibilityReportMeasurementState = z.output<typeof visibilityReportMeasurementStateSchema>

export const visibilityReportMeasurementSchema = z.object({
  state: visibilityReportMeasurementStateSchema,
  /** Revision currently active at read time; null for a simple project. */
  activeRevision: z.number().int().positive().nullable(),
  /** Revision that supplied the selected stored evidence; null with no stored evidence. */
  measuredRevision: z.number().int().positive().nullable(),
  /** A material active-plan change has assignments that no selected run measured yet. */
  awaitingSweep: z.boolean(),
  pendingAssignmentCount: z.number().int().nonnegative(),
  completedAt: dateTimeSchema.nullable(),
}).strict()
export type VisibilityReportMeasurement = z.output<typeof visibilityReportMeasurementSchema>

export const visibilityReportSelectionSchema = z.object({
  mode: visibilityReportResolvedModeSchema,
  queryClass: visibilityReportQueryClassSchema,
  scope: visibilityReportScopeOptionSchema,
  /** Selected frozen market refinement, omitted when reading the full scope. */
  market: visibilityReportScopeOptionSchema.optional(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  location: visibilityReportLocationSelectionSchema,
  time: z.object({ from: dateTimeSchema.nullable(), to: dateTimeSchema.nullable() }).strict(),
  revision: z.number().int().positive().nullable(),
  run: z.object({ id: z.string().nullable(), explicit: z.boolean() }).strict(),
  provenance: visibilityReportProvenanceSchema,
  measurement: visibilityReportMeasurementSchema,
  availability: z.discriminatedUnion('state', [
    z.object({ state: z.literal('available') }).strict(),
    z.object({ state: z.literal('unsupported'), reason: z.literal('advanced-v1') }).strict(),
  ]),
}).strict()
export type VisibilityReportSelection = z.output<typeof visibilityReportSelectionSchema>

export const visibilityReportResponseSchema = z.object({
  selection: visibilityReportSelectionSchema,
  /** Server-derived choices from the same frozen definitions and stored evidence. */
  scopeOptions: z.array(visibilityReportScopeOptionSchema),
  filterOptions: visibilityReportFilterOptionsSchema,
  populations: z.array(visibilityReportPopulationSchema).min(1),
  /** Engine coverage across all queries for a selected Simple sweep with queryClass=all. */
  allQueryProviders: z.array(visibilityReportProviderBreakdownSchema).optional(),
}).strict().superRefine((value, ctx) => {
  const expected = value.selection.queryClass === 'all'
    ? ['branded', 'non-brand', 'unknown']
    : [value.selection.queryClass]
  const actual = value.populations.map(population => population.queryClass)
  if (actual.length !== expected.length || actual.some((queryClass, index) => queryClass !== expected[index])) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['populations'],
      message: 'Populations must exactly match the selected query class order',
    })
  }
  // An available change is this population's own summary rate minus the previous
  // sweep's rate, for a selected run (the measurementMetricDeltaSchema precedent).
  for (const [populationIndex, population] of value.populations.entries()) {
    const comparison = population.comparison
    if (comparison?.state !== 'available') continue
    for (const key of ['mentionCoverage', 'citationCoverage', 'propertyReach'] as const) {
      const change = comparison[key]
      if (change.state !== 'available') continue
      const path = ['populations', populationIndex, 'comparison', key]
      const current = population.summary[key].rate
      const previous = change.previous.rate
      if (current === null) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: 'Available changes require a current rate' })
      }
      if (previous === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...path, 'previous', 'rate'],
          message: 'Available changes require a previous rate',
        })
      }
      if (current !== null && previous !== null && Math.abs(change.delta - (current - previous)) > Number.EPSILON) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, 'delta'], message: 'Delta must equal current minus previous' })
      }
      if (value.selection.run.id === null) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: 'Available changes require a selected run' })
      }
    }
  }
})
export type VisibilityReportResponse = z.output<typeof visibilityReportResponseSchema>

export const visibilityReportScopeErrorReasonSchema = z.enum(['retired-scope', 'retired-market'])
export type VisibilityReportScopeErrorReason = z.output<typeof visibilityReportScopeErrorReasonSchema>
export const VisibilityReportScopeErrorReasons = visibilityReportScopeErrorReasonSchema.enum

/**
 * Typed `error.details` on a report `VALIDATION_ERROR` whose selected scope or
 * market refinement no longer exists. The project scope is never retired. A
 * retired market refinement always names a market; a retired scope may be a
 * Group, a market, or a Property.
 */
export const visibilityReportScopeErrorDetailsSchema = z.object({
  reason: visibilityReportScopeErrorReasonSchema,
  kind: visibilityReportScopeKindSchema.exclude(['project']),
  key: nonBlankIdSchema,
}).strict().superRefine((details, ctx) => {
  if (details.reason === VisibilityReportScopeErrorReasons['retired-market'] && details.kind !== 'market') {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['kind'], message: 'retired-market details must name a market' })
  }
})
export type VisibilityReportScopeErrorDetails = z.output<typeof visibilityReportScopeErrorDetailsSchema>

/** Reads retired-scope details from an untrusted error body; anything else is `undefined`. */
export function parseVisibilityReportScopeErrorDetails(value: unknown): VisibilityReportScopeErrorDetails | undefined {
  const parsed = visibilityReportScopeErrorDetailsSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
