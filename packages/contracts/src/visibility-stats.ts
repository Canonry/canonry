import { shareOfVoiceContextFields } from './share-of-voice.js'
import { queryClassSchema } from './query-class.js'
import { z } from 'zod'
import { fraction, percent } from './ratio-unit.js'
import { queryTopicReadFilterSchema, type QueryTopicReadFilter } from './query-topics.js'
import { competitorIdentityChangedAtSchema, competitorSetChangedAtSchema } from './analytics.js'

/**
 * Aggregated answer-visibility stats — per-query mention / citation counts
 * with a sample size, pooled across many runs, with an optional per-provider
 * breakdown.
 *
 * The two signals stay independent and tri-state-correct (see AGENTS.md
 * "Vocabulary (Critical)"):
 *
 *   - **mentioned** = the brand appears in the answer TEXT
 *     (`query_snapshots.answer_mentioned === true`). It is tri-state: `null`
 *     means "not checked" (legacy row / never computed) and is EXCLUDED from
 *     `checked` — never counted as not-mentioned. `checked` is therefore the
 *     correct denominator (sample size `n`) for a mention proportion.
 *   - **cited** = the domain appears in the source/grounding list
 *     (`query_snapshots.citation_state === 'cited'`, read through
 *     `readCitationState`). An answer from an engine that returns no sources
 *     (a local model) is `not-measured`: it is counted in
 *     `citationNotMeasured` and leaves the citation denominator, which is
 *     `total - citationNotMeasured`.
 *
 * The endpoint returns raw COUNTS so a consumer can compute a confidence
 * interval (e.g. Wilson) over the right `n`, plus the convenience rates the
 * CLI / dashboard render directly (no client-side recomputation).
 */
export const visibilityStatsCountsSchema = z.object({
  /** Total (query × provider) snapshots observed in the window. */
  total: z.number().int(),
  /**
   * Snapshots whose engine returns no sources, so their citation was never
   * measured. They are in neither side of `citedRate`, whose denominator is
   * `total - citationNotMeasured`. Their mention still counts.
   */
  citationNotMeasured: z.number().int(),
  /**
   * Snapshots where `answerMentioned !== null` — the sample size (`n`) for the
   * mention proportion. Tri-state `null` ("not checked") is excluded.
   */
  checked: z.number().int(),
  /** Snapshots where `answerMentioned === true` (brand named in the answer text). */
  mentioned: z.number().int(),
  /** Snapshots where `citationState === 'cited'` (domain in the grounding / source list). */
  cited: z.number().int(),
  /** `mentioned / checked`, rounded to 4 dp; `null` when `checked === 0` (rate undefined over no samples). */
  mentionRate: fraction().nullable(),
  /** `cited / (total - citationNotMeasured)`, rounded to 4 dp; `null` when no snapshot's citation was measured. */
  citedRate: fraction().nullable(),
})
export type VisibilityStatsCounts = z.infer<typeof visibilityStatsCountsSchema>

/** Per-provider counts for one query (or the pooled roll-up across all queries). */
export const visibilityStatsProviderEntrySchema = visibilityStatsCountsSchema.extend({
  provider: z.string(),
  /** Earliest snapshot `createdAt` (ISO 8601) contributing to these counts. */
  firstObserved: z.string(),
  /** Latest snapshot `createdAt` (ISO 8601) contributing to these counts. */
  lastObserved: z.string(),
})
export type VisibilityStatsProviderEntry = z.infer<typeof visibilityStatsProviderEntrySchema>

/** Pooled (across providers) counts for one tracked query, plus an optional per-provider breakdown. */
export const visibilityStatsQueryEntrySchema = visibilityStatsCountsSchema.extend({
  /** The tracked query's id. */
  queryId: z.string().nullable(),
  /** The query text. */
  query: z.string(),
  firstObserved: z.string(),
  lastObserved: z.string(),
  /**
   * The class the query is measured under, as the query list reports it:
   * `branded` or `non-brand`, `null` when it has no single class (a project
   * with no brand name, or an Advanced query assigned under both or neither).
   */
  queryClass: queryClassSchema.nullable().optional(),
  /**
   * Per-provider breakdown — present only when `groupBy=provider`. Each
   * entry's counts sum to this query's pooled counts.
   */
  providers: z.array(visibilityStatsProviderEntrySchema).optional(),
})
export type VisibilityStatsQueryEntry = z.infer<typeof visibilityStatsQueryEntrySchema>

/** Echoes the window the aggregation actually used. */
export const visibilityStatsWindowSchema = z.object({
  /** Inclusive lower bound on `runs.createdAt` (ISO 8601; a date-only value is that UTC day's start), or `null` for unbounded. Echoes the raw value the caller passed. */
  since: z.string().nullable(),
  /** Inclusive upper bound on `runs.createdAt` (ISO 8601; a date-only value covers the whole UTC day), or `null` for unbounded. Echoes the raw value the caller passed. */
  until: z.string().nullable(),
  /** When set, the aggregation used the most recent N answer-visibility runs instead of a date window. */
  lastRuns: z.number().int().nullable(),
  /** Number of (completed / partial, non-probe) answer-visibility runs included. */
  runCount: z.number().int(),
})
export type VisibilityStatsWindow = z.infer<typeof visibilityStatsWindowSchema>

/** `provider`: per-engine breakdowns. `topic`: one row per query topic (`byTopic`). */
export const visibilityStatsGroupBySchema = z.enum(['provider', 'topic'])
export type VisibilityStatsGroupBy = z.infer<typeof visibilityStatsGroupBySchema>

/**
 * The class a by-topic figure covers: the requested `queryClass` (non-brand by
 * default), or `pooled` when the project has no usable brand name to classify
 * by. Branded and non-brand answers never share a denominator.
 */
export const visibilityStatsTopicQueryClassSchema = z.enum(['branded', 'non-brand', 'pooled'])
export type VisibilityStatsTopicQueryClass = z.infer<typeof visibilityStatsTopicQueryClassSchema>

/** One engine's counts inside a by-topic row. */
export const visibilityStatsTopicProviderSchema = visibilityStatsProviderEntrySchema.extend({
  /** `total - citationNotMeasured`: the denominator of `citedRate` (its numerator is `cited`). */
  citationMeasured: z.number().int(),
})
export type VisibilityStatsTopicProvider = z.infer<typeof visibilityStatsTopicProviderSchema>

/** One competitor's pooled brand-mention count within the window. */
export const visibilityStatsShareCompetitorSchema = z.object({
  domain: z.string(),
  /** Snapshots (with answer text) in the window where this competitor's brand appeared. */
  mentions: z.number().int(),
  /**
   * This competitor's part of every brand mention in the frame,
   * `mentions / (projectMentions + competitorMentions)` as 0-100, so the
   * project's `percent` and every competitor's `share` sum to 100 (up to
   * rounding). `null` whenever `percent` is. Optional so a newer client reads
   * an older API.
   */
  share: percent().nullable().optional(),
  /**
   * Rank by mentions among the project and every competitor in the frame, 1 = most.
   * Equal mentions share a rank and the next rank skips (1, 2, 2, 4).
   * `null` whenever `percent` is. Optional, as `share`.
   */
  rank: z.number().int().positive().nullable().optional(),
})
export type VisibilityStatsShareCompetitor = z.infer<typeof visibilityStatsShareCompetitorSchema>

/**
 * **Share of voice** across the window — how often the project's brand is
 * named in answer TEXT vs tracked competitors:
 *   `share = projectMentions / (projectMentions + competitorMentions)`.
 * Per-snapshot (binary), mirroring `answerMentioned` — matches `buildMentionShare`.
 * Present only when the caller passes `shareOfVoice=1`.
 *
 * SCOPED BY `queryClass`, which defaults to `non-brand`. A branded query hands
 * the model the project's name, so the project is named on nearly all of them
 * and a competitor structurally cannot be; one pooled denominator therefore
 * reports brand recall as category placement. `branded` is available on request
 * and is a recognition figure, never a competitive one.
 *
 * `percent` is `null` when no competitors are configured or no brand is named
 * in scope. Both are undefined proportions; `competitorCount` distinguishes
 * the missing frame from a configured 0/0 frame.
 */
export const visibilityStatsShareOfVoiceSchema = z.object({
  ...shareOfVoiceContextFields,
  measurementScope: z.enum(['project', 'all-markets']).optional(),
  /**
   * Which class the figures cover. `pooled` appears only when the project has no
   * usable brand alias, so no split was possible — never as a default.
   */
  queryClass: z.enum(['branded', 'non-brand', 'pooled']),
  /** `projectMentions / (projectMentions + competitorMentions)` as 0-100; `null` without a frame or for 0/0 mentions. */
  percent: percent().nullable(),
  /** Number of tracked competitors in the frame, including those with zero mentions. */
  competitorCount: z.number().int().nonnegative(),
  /** Snapshots (with answer text) where the project's brand appeared in the answer. */
  projectMentions: z.number().int(),
  /** Snapshots (with answer text) where any tracked competitor's brand appeared. */
  competitorMentions: z.number().int(),
  /** Snapshots that carried answer text — the universe the mentions were counted over. */
  snapshotsWithAnswerText: z.number().int(),
  /**
   * The project's rank by mentions among itself and the `competitorCount`
   * competitors in the frame, by the same rule as each competitor's `rank`.
   * `null` whenever `percent` is. Optional so a newer client reads an older API.
   */
  projectRank: z.number().int().positive().nullable().optional(),
  /** Per-competitor mention counts, descending; only competitors with ≥1 mention appear. */
  perCompetitor: z.array(visibilityStatsShareCompetitorSchema),
})
export type VisibilityStatsShareOfVoice = z.infer<typeof visibilityStatsShareOfVoiceSchema>

/**
 * One by-topic row: the answers to one topic's CURRENT tracked queries in the
 * class scope, or the `Unassigned` row for tracked queries with no topic.
 * Mention and citation are separate signals, each with its numerator and
 * denominator: `mentionRate = mentioned / checked` (a not-checked answer is in
 * neither), `citedRate = cited / citationMeasured` (an answer from an engine
 * that returns no sources is in neither). The rows partition the scope, so
 * they sum to `byQueryClass` for that class (`totals` when pooled).
 */
export const visibilityStatsTopicRowSchema = visibilityStatsCountsSchema.extend({
  /** The topic's id; `null` on the `Unassigned` row. */
  topicId: z.string().nullable(),
  /** The topic's name, or `Unassigned`. */
  name: z.string(),
  /** Tracked queries in this row now that are in the class scope: the queries these counts cover. */
  queryCount: z.number().int(),
  /** Tracked queries in this row now that are in the other class, left out of these counts on purpose. */
  otherClassQueryCount: z.number().int(),
  /** `total - citationNotMeasured`: the denominator of `citedRate` (its numerator is `cited`). */
  citationMeasured: z.number().int(),
  /** Earliest answer counted here (ISO 8601); `null` when the window holds none. */
  firstObserved: z.string().nullable(),
  /** Latest answer counted here (ISO 8601); `null` when the window holds none. */
  lastObserved: z.string().nullable(),
  /** Per-engine counts, by provider name; they sum to this row. An engine with no answer here is absent. */
  providers: z.array(visibilityStatsTopicProviderSchema),
  /**
   * Brand-mention share within this row's answers, in the row's class: present
   * when the read asked for `shareOfVoice`. Every row is counted against the
   * whole read's competitors (the tracked ones, or else the observed ones the
   * whole read selected; the observed floor never applies to one topic), so
   * with no topic filter the rows' mention counts sum to the read's own
   * `shareOfVoice`, and `topic=` reads the same figures as that row.
   */
  shareOfVoice: visibilityStatsShareOfVoiceSchema.optional(),
})
export type VisibilityStatsTopicRow = z.infer<typeof visibilityStatsTopicRowSchema>

export const visibilityStatsByTopicSchema = z.object({
  /**
   * Always `current`: every window is read through each topic's queries as
   * they are NOW, so a topic's history is how today's members performed, and a
   * query moved between topics carries its whole history with it.
   */
  membership: z.literal('current'),
  /** The class every row covers. */
  queryClass: visibilityStatsTopicQueryClassSchema,
  /** Topics in their display order, then the `Unassigned` row. */
  rows: z.array(visibilityStatsTopicRowSchema),
})
export type VisibilityStatsByTopic = z.infer<typeof visibilityStatsByTopicSchema>

/** The topic a read was narrowed to (`topic=`). */
export const visibilityStatsTopicFilterSchema = queryTopicReadFilterSchema
export type VisibilityStatsTopicFilter = QueryTopicReadFilter



export const visibilityStatsDtoSchema = z.object({
  project: z.string(),
  /**
   * The breakdown requested (`provider` or `topic`); OMITTED when none was
   * (absent = no breakdown). Optional rather than nullable: hey-api drops
   * `null` from a nullable enum, which would mistype the common case.
   */
  groupBy: visibilityStatsGroupBySchema.optional(),
  /**
   * Present when the read was narrowed to one topic (`topic=`): every count,
   * row and share of voice below covers that topic's current queries only.
   */
  topic: visibilityStatsTopicFilterSchema.optional(),
  window: visibilityStatsWindowSchema,
  /** Pooled counts across every tracked query in the window, branded and non-brand together. */
  totals: visibilityStatsCountsSchema,
  /**
   * `totals` split by each query's class. Branded and non-brand answers never
   * share a rate, so compare these, not `totals`. `unclassified` holds queries
   * with no single class. `queryClass` does not change it: that parameter
   * scopes share of voice and `byTopic` only.
   */
  byQueryClass: z.object({
    branded: visibilityStatsCountsSchema,
    nonBrand: visibilityStatsCountsSchema,
    unclassified: visibilityStatsCountsSchema,
  }).optional(),
  /**
   * Pooled per-provider counts across every tracked query — present only when
   * `groupBy=provider`. Each entry's counts sum to `totals`.
   */
  byProvider: z.array(visibilityStatsProviderEntrySchema).optional(),
  /** Per-query stats, sorted by query text. Only queries with ≥1 snapshot in the window appear. */
  queries: z.array(visibilityStatsQueryEntrySchema),
  /** Share of voice vs tracked competitors, non-brand queries by default — present only when `shareOfVoice=1` was requested. */
  shareOfVoice: visibilityStatsShareOfVoiceSchema.optional(),
  /**
   * Mention and citation counts per query topic, in one query class
   * (non-brand by default, `queryClass` to change it) — present only when
   * `groupBy=topic`. Simple projects only.
   */
  byTopic: visibilityStatsByTopicSchema.optional(),
})
export type VisibilityStatsDto = z.infer<typeof visibilityStatsDtoSchema>

// ────────────────────────────────────────────────────────────────────────────
// Month-over-month comparison (`GET /projects/:name/visibility-compare`).
//
// A statistically honest m/m primitive so report builders never hand-roll AEO
// deltas. Method, per the statistician panel that scoped it:
//   - Primary metric = SHARE OF VOICE (brand vs competitor mentions in the SAME
//     answers). It is less exposed to a model's broad naming propensity than an
//     absolute rate, but it does NOT make a model transition comparable.
//     Providers must pass the model-continuity gate before any metric can carry
//     a directional call.
//   - Every rate is pooled per-snapshot over the whole month (K-invariant — a
//     mean of per-sweep rates, NOT `1-(1-p)^K` union which climbs with sweep
//     count, NOR an OR-over-providers per-query rate which climbs with provider
//     count; both were rejected precisely because they fabricate m/m moves).
//   - Comparison is restricted to common query/provider PAIRS present in BOTH
//     months so query/provider coverage churn can't leak in.
//   - Every figure carries a Wilson interval; the verdict is `within-noise` when
//     the two periods' CIs overlap, so a move on a handful of mentions is never
//     called a decline.
// ────────────────────────────────────────────────────────────────────────────

/** `within-noise`: the periods' CIs overlap (do not call it a change). `moved`: disjoint CIs. `insufficient-data`: a period has no denominator. Model-continuity verdicts block a directional call. */
export const visibilityCompareVerdictSchema = z.enum([
  'within-noise',
  'moved',
  'insufficient-data',
  'model-discontinuous',
  'model-unknown',
])
export type VisibilityCompareVerdict = z.infer<typeof visibilityCompareVerdictSchema>

/** Sign of the point move — display only; never overrides the statistical `verdict`. */
export const visibilityCompareDirectionSchema = z.enum(['up', 'down', 'flat'])
export type VisibilityCompareDirection = z.infer<typeof visibilityCompareDirectionSchema>

/** One period's value for one metric: a proportion `[0,1]` with its Wilson interval and the raw counts it came from. */
export const visibilityCompareMetricPeriodSchema = z.object({
  /** Why this period can or cannot produce a proportion. Raw numerator counts remain visible when the frame is missing. */
  availability: z.enum(['available', 'no-observations', 'no-competitive-frame', 'classification-unavailable']),
  /** The proportion in `[0,1]`, rounded to 4 dp; `null` when `denominator === 0` (undefined over no data). */
  point: fraction().nullable(),
  /** Wilson 95% lower bound `[0,1]`; `null` when `denominator === 0`. */
  ciLow: fraction().nullable(),
  /** Wilson 95% upper bound `[0,1]`; `null` when `denominator === 0`. */
  ciHigh: fraction().nullable(),
  /** Successes (mentions / citations / project-brand mentions), preserved even when the competitive frame is unavailable. */
  numerator: z.number().int(),
  /** Sample size the proportion is over (checked snapshots / total / project+competitor brand mentions). */
  denominator: z.number().int(),
  /**
   * Observations missing this metric's own signal, excluded from its
   * denominator: an unknown mention for a class mention rate, incomplete
   * source capture for a class cited rate, and, on frames that record capture
   * completeness (Advanced), for the pooled cited rate and cited share of voice.
   */
  excludedUnknown: z.number().int().nonnegative().optional(),
  /**
   * Cited-rate rows the provider answered with no retrieval step at all
   * (`retrievalStatus = 'not-used'`). They cite nothing by construction, so
   * they leave the cited denominator rather than count as a searched miss;
   * they remain in the mention denominator, since brand recall does not need
   * search. Only set on frames that record retrieval status.
   */
  excludedNoRetrieval: z.number().int().nonnegative().optional(),
  /**
   * Cited rows whose engine returns no sources at all (a local model with no
   * web access; `citationState = 'not-measured'`). Whether they cite anyone
   * was never measured, so they leave every cited denominator, including
   * cited share of voice; they remain in the mention denominator. Set on a
   * cited metric whenever such a row is in the basket.
   */
  excludedNotMeasured: z.number().int().nonnegative().optional(),
})
export type VisibilityCompareMetricPeriod = z.infer<typeof visibilityCompareMetricPeriodSchema>

export const visibilityCompareMetricKeySchema = z.enum([
  'mention-share-of-voice',
  'cited-share-of-voice',
  'mention-rate',
  'cited-rate',
  'mention-rate-branded',
  'cited-rate-branded',
  'mention-rate-non-brand',
  'cited-rate-non-brand',
])
export type VisibilityCompareMetricKey = z.infer<typeof visibilityCompareMetricKeySchema>

/** Branded and non-brand rates. Unfiltered Advanced responses frame them with `classComparison`. */
const VISIBILITY_COMPARE_CLASS_METRIC_KEYS: readonly VisibilityCompareMetricKey[] = [
  'mention-rate-branded',
  'cited-rate-branded',
  'mention-rate-non-brand',
  'cited-rate-non-brand',
]

export function isVisibilityCompareClassMetric(key: VisibilityCompareMetricKey): boolean {
  return VISIBILITY_COMPARE_CLASS_METRIC_KEYS.includes(key)
}

/** One metric compared across the two periods. */
export const visibilityCompareMetricSchema = z.object({
  key: visibilityCompareMetricKeySchema,
  /** Human label ("Named share of voice", "Cited rate", …). */
  label: z.string(),
  /**
   * Query class behind this metric. Both share-of-voice metrics read
   * `non-brand`. `all` marks `mention-rate` and `cited-rate`, which pool
   * branded and non-brand queries on purpose, kept for compatibility; the
   * class rates carry the split. `pooled` means no usable project identity
   * existed for the requested split.
   */
  queryClass: z.enum(['all', 'branded', 'non-brand', 'pooled']),
  /**
   * `true` for share of voice, which is less exposed to broad model-wide naming
   * propensity than an absolute rate. It does not bypass model continuity: no
   * metric can make a directional call when every provider is excluded.
   */
  driftRobust: z.boolean(),
  from: visibilityCompareMetricPeriodSchema,
  to: visibilityCompareMetricPeriodSchema,
  /** `to.point / from.point`; `null` when `from.point` is `0` or `null` (ratio undefined). */
  rateRatio: z.number().nullable(),
  /** Sign of `to.point - from.point`; `null` when either point is `null`. */
  direction: z.union([visibilityCompareDirectionSchema, z.null()]),
  verdict: visibilityCompareVerdictSchema,
})
export type VisibilityCompareMetric = z.infer<typeof visibilityCompareMetricSchema>

/** One compared period's run window. */
export const visibilityComparePeriodWindowSchema = z.object({
  /** The `YYYY-MM` requested. */
  month: z.string(),
  /** Resolved inclusive ISO bounds the month expanded to. */
  since: z.string(),
  until: z.string(),
  /** Completed/partial, non-probe answer-visibility runs in the month. */
  runCount: z.number().int(),
  /**
   * `true` when `runCount` is below the reliability floor (`< 5` sweeps): the
   * intervals are wide and a `moved` verdict is unlikely to be reachable. A
   * signal to raise the sweep schedule, surfaced so the report can caveat.
   */
  lowRunCount: z.boolean(),
})
export type VisibilityComparePeriodWindow = z.infer<typeof visibilityComparePeriodWindowSchema>

/**
 * The comparability frame: only query/provider pairs present in BOTH periods
 * are compared, so a query added/removed or different provider coverage between
 * months never masquerades as an AEO change. Exclusions are surfaced, not hidden.
 */
export const visibilityCompareBasketSchema = z.object({
  /** Distinct tracked queries with at least one common provider pair — the compared universe. */
  queryCount: z.number().int(),
  /** Queries observed only in `from` (dropped from the comparison). */
  excludedFromOnly: z.number().int(),
  /** Queries observed only in `to`. */
  excludedToOnly: z.number().int(),
  /**
   * The compared engine set: providers with ≥1 common query/provider pair.
   */
  providers: z.array(z.string()),
  /** Providers observed in either period that did not make the basket (dropped from the comparison). */
  excludedProviders: z.array(z.string()),
})
export type VisibilityCompareBasket = z.infer<typeof visibilityCompareBasketSchema>

/**
 * A provider whose stored `model` id set differs between the two periods (an
 * operator config change is visible here; a SILENT upstream version bump under
 * an unchanged id is NOT — the stored `model` is the configured id, so absence
 * of a change here does not prove the model was stable). Reported only when
 * BOTH periods observed at least one model id for the provider: an empty side
 * means "no model recorded" (legacy null-model rows), not a change. The
 * `continuity` field is the enforcement decision: it excludes providers whose
 * model id is unknown, changed, or mixed within a month.
 */
export const visibilityCompareModelChangeSchema = z.object({
  provider: z.string(),
  fromModels: z.array(z.string()),
  toModels: z.array(z.string()),
})
export type VisibilityCompareModelChange = z.infer<typeof visibilityCompareModelChangeSchema>

/** How one provider fared against the strict model-continuity gate. */
export const visibilityCompareProviderContinuityStatusSchema = z.enum([
  'included',
  'model-discontinuous',
  'model-unknown',
])
export type VisibilityCompareProviderContinuityStatus = z.infer<typeof visibilityCompareProviderContinuityStatusSchema>

export const visibilityCompareProviderContinuitySchema = z.object({
  provider: z.string(),
  /** `included` only when both months carry exactly one known model id, identical across the two, and NO snapshot with an unrecorded (null) model — a null mixed alongside a known id still marks the period `model-unknown`. */
  status: visibilityCompareProviderContinuityStatusSchema,
  fromModels: z.array(z.string()),
  toModels: z.array(z.string()),
})
export type VisibilityCompareProviderContinuity = z.infer<typeof visibilityCompareProviderContinuitySchema>

/** The continuity state for the full comparison, including every provider with common query/provider pairs. */
export const visibilityCompareContinuityStatusSchema = z.enum([
  'comparable',
  'model-discontinuous',
  'model-unknown',
  'insufficient-data',
])
export type VisibilityCompareContinuityStatus = z.infer<typeof visibilityCompareContinuityStatusSchema>

export const visibilityCompareContinuitySchema = z.object({
  status: visibilityCompareContinuityStatusSchema,
  /** Providers retained in the directional comparison after the continuity gate. */
  comparedProviders: z.array(z.string()),
  /** Every provider with common query/provider pairs, including excluded ones and their model evidence. */
  providers: z.array(visibilityCompareProviderContinuitySchema),
})
export type VisibilityCompareContinuity = z.infer<typeof visibilityCompareContinuitySchema>

/** Per-provider raw counts for both periods — feeds the engines×months coverage matrix a report renders. */
export const visibilityCompareProviderRowSchema = z.object({
  provider: z.string(),
  from: z.object({ checked: z.number().int(), mentioned: z.number().int(), cited: z.number().int() }),
  to: z.object({ checked: z.number().int(), mentioned: z.number().int(), cited: z.number().int() }),
})
export type VisibilityCompareProviderRow = z.infer<typeof visibilityCompareProviderRowSchema>

/**
 * Per-query mention COUNT for both periods (a query counts if ≥1 provider named
 * it — the same per-query framing the dashboard overview hero uses). Reported as
 * a count, never a rate: the pooled "any sweep" per-query rate is K-inflated.
 */
export const visibilityCompareQueriesMentionedSchema = z.object({
  from: z.object({ count: z.number().int(), of: z.number().int() }),
  to: z.object({ count: z.number().int(), of: z.number().int() }),
})
export type VisibilityCompareQueriesMentioned = z.infer<typeof visibilityCompareQueriesMentionedSchema>

/** All class metrics remain independent; these selectors narrow the common measurement population. */
export const visibilityCompareSelectionSchema = z.object({
  scope: z.enum(['project', 'group', 'market', 'property']).optional(),
  scopeKey: z.string().min(1).optional(),
  marketKey: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  location: z.string().min(1).optional(),
})
export type VisibilityCompareSelection = z.infer<typeof visibilityCompareSelectionSchema>

export const visibilityCompareClassComparisonSchema = z.object({
  from: visibilityComparePeriodWindowSchema,
  to: visibilityComparePeriodWindowSchema,
  basket: visibilityCompareBasketSchema,
  continuity: visibilityCompareContinuitySchema,
  modelChanges: z.array(visibilityCompareModelChangeSchema),
})

export const visibilityCompareDtoSchema = z.object({
  project: z.string(),
  selection: visibilityCompareSelectionSchema.optional(),
  /** Frozen Advanced cohort used by the additive class metrics; legacy project metrics retain their original frame. */
  classComparison: visibilityCompareClassComparisonSchema.optional(),
  from: visibilityComparePeriodWindowSchema,
  to: visibilityComparePeriodWindowSchema,
  basket: visibilityCompareBasketSchema,
  /**
   * Ordered: mention SoV (primary), cited SoV, mention rate (level), cited rate,
   * then the class rates (`mention-rate-branded`, `cited-rate-branded`,
   * `mention-rate-non-brand`, `cited-rate-non-brand`). Read metrics by `key`.
   */
  metrics: z.array(visibilityCompareMetricSchema),
  queriesMentioned: visibilityCompareQueriesMentionedSchema,
  byProvider: z.array(visibilityCompareProviderRowSchema),
  /** Providers whose configured model id set changed between the periods (empty = none detected). */
  modelChanges: z.array(visibilityCompareModelChangeSchema),
  /** Strict model-continuity evidence and the providers that remain comparable. */
  continuity: visibilityCompareContinuitySchema,
  /** Per-competitor mention counts within each period's basket (for the SoV detail). */
  competitors: z.object({
    from: z.array(visibilityStatsShareCompetitorSchema),
    to: z.array(visibilityStatsShareCompetitorSchema),
  }),
  /**
   * When the project's competitor names last changed (`competitorIdentityChangedAtSchema`).
   * Project-frame share of voice reads both months with the tracked
   * competitors' current names (curated plus auto-detected, minus blocked),
   * so a comparison quoted before a change to those names was restated at
   * that time; a market pin or learned-name change moves this time without
   * changing share of voice. Absent from a scoped comparison (a `scope` of
   * group, market or property, or a `marketKey`), which reads the frozen
   * plan frame only.
   */
  competitorIdentityChangedAt: competitorIdentityChangedAtSchema.optional(),
  /** When the tracked competitor set was last changed; absent from scoped frozen comparisons. */
  competitorSetChangedAt: competitorSetChangedAtSchema.optional(),
})
export type VisibilityCompareDto = z.infer<typeof visibilityCompareDtoSchema>

/**
 * Calendar-month window for a `YYYY-MM` string as inclusive ISO 8601 UTC bounds:
 * `since` = the first instant of the month, `until` = its last millisecond. Pure —
 * never reads the clock (a future-month guard, which needs "now", belongs in the
 * route). Throws `RangeError` on a malformed or out-of-range month so the caller
 * can map it to a `validationError`.
 */
export function calendarMonthBounds(month: string): { since: string; until: string } {
  const match = /^(\d{4})-(\d{2})$/.exec(month)
  if (!match) throw new RangeError('month must be in YYYY-MM format')
  const year = Number(match[1])
  const mon = Number(match[2])
  if (mon < 1 || mon > 12) throw new RangeError('month must be between 01 and 12')
  return {
    since: new Date(Date.UTC(year, mon - 1, 1)).toISOString(),
    until: new Date(Date.UTC(year, mon, 1) - 1).toISOString(),
  }
}
