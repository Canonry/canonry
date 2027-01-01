import { integerParameter } from './decimal-integer.js'
import { WINDOW_SETS, parseWindowIn, windowDays } from './time-window.js'
import { shareOfVoiceContextFields } from './share-of-voice.js'
import { z } from 'zod'
import { calendarDateSchema } from './google-ads.js'
import { fraction, percent } from './ratio-unit.js'
import { validationError } from './errors.js'
import { measurementExecutionIdentitySchema } from './measurement-run.js'
import { modelPointerChangeDisclosureSchema } from './model-pointers.js'
import { queryClassFilterSchema } from './query-class.js'
import { queryTopicReadFilterSchema } from './query-topics.js'
import { sourceCategorySchema } from './source-categories.js'
import { surfaceClassSchema } from './surface-class.js'

export const metricsWindowSchema = z.enum(WINDOW_SETS.metrics)
export type MetricsWindow = z.infer<typeof metricsWindowSchema>
export const trendDirectionSchema = z.enum(['improving', 'declining', 'stable'])
export type TrendDirection = z.infer<typeof trendDirectionSchema>
/** `not-measured` is a citation lane only: every latest answer to the query carries no sources. */
export const gapCategorySchema = z.enum(['cited', 'gap', 'uncited', 'not-measured'])
export type GapCategory = z.infer<typeof gapCategorySchema>

// Mode toggle for analytics views — `mentioned` = brand appears in the answer
// prose; `cited` = domain appears in the source/grounding list. See AGENTS.md
// "Vocabulary (Critical)" for the full distinction.
export const visibilityMetricModeSchema = z.enum(['mentioned', 'cited'])
export type VisibilityMetricMode = z.infer<typeof visibilityMetricModeSchema>
export const VisibilityMetricModes = visibilityMetricModeSchema.enum

/**
 * Citation + mention rates for one provider (or the overall roll-up) within a
 * window or bucket. The two signals have different bases: an answer whose
 * engine returns no sources (a local model) is a mention observation but never
 * a citation one, so it is counted in `citationNotMeasured` and left out of
 * `citationRate`.
 */
export const providerMetricSchema = z.object({
  /**
   * `cited / (total - citationNotMeasured)`. Null when there are answers but
   * none carries sources, so the citation was not measured; 0 with no answers.
   */
  citationRate: fraction().nullable(),
  cited: z.number().int(),
  /** Every answer in scope. The base of `mentionRate`. */
  total: z.number().int(),
  /** Answers whose engine returns no sources; outside every cited figure. */
  citationNotMeasured: z.number().int().nonnegative(),
  /**
   * The answers whose sources were checked: the base of `citationRate`, sent
   * so a reader prints it rather than subtracting. Absent from servers before
   * it existed, whose citation base was `total`.
   */
  citedTotal: z.number().int().nonnegative().optional(),
  mentionRate: fraction(),
  mentionedCount: z.number().int(),
})
export type ProviderMetric = z.infer<typeof providerMetricSchema>

const modelIdSchema = z.string().trim().min(1)
const canonicalModelIdsSchema = z.array(modelIdSchema).min(1).superRefine((models, ctx) => {
  for (let index = 1; index < models.length; index += 1) {
    if (models[index - 1]! >= models[index]!) {
      ctx.addIssue({
        code: 'custom',
        message: 'mixed model IDs must be sorted and unique',
        path: [index],
      })
    }
  }
})

/**
 * Model evidence from the snapshots contributing to an observation. `unknown`
 * means every contributing snapshot lacked a model; it is distinct from an
 * absent provider observation. `mixed` preserves contradictory or partially
 * legacy evidence instead of choosing an arbitrary model.
 */
export const modelEvidenceStateSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('known'),
    model: modelIdSchema,
  }),
  z.object({
    status: z.literal('unknown'),
  }),
  z.object({
    status: z.literal('mixed'),
    models: canonicalModelIdsSchema,
    includesUnknown: z.boolean(),
  }),
])
export type ModelEvidenceState = z.infer<typeof modelEvidenceStateSchema>

export const modelAttributionEventSchema = z.object({
  /** First logical sweep where the `to` evidence state was observed. */
  observedAt: z.string(),
  /** Existing categorical trend bucket key, not a claimed transition time. */
  bucketStartDate: z.string(),
  from: modelEvidenceStateSchema,
  to: modelEvidenceStateSchema,
  /**
   * True when `from` is the pre-window anchor rather than an in-window sweep,
   * so the change happened at some point between the last pre-window sweep and
   * `observedAt` — not necessarily inside the window. Omitted when false.
   * Consumers should date these "on or before", never as an in-window event.
   */
  fromPreWindowAnchor: z.boolean().optional(),
  /**
   * Observation time of the pre-window anchor sweep `from` came from. Present
   * only alongside `fromPreWindowAnchor`, and it closes the date range: the
   * change happened after `anchorObservedAt` and on or before `observedAt`.
   * Without it a consumer can only say "on or before".
   */
  anchorObservedAt: z.string().optional(),
})
export type ModelAttributionEvent = z.infer<typeof modelAttributionEventSchema>

/**
 * Cap on the transitions returned per provider. A provider that oscillates
 * between two model ids sweep after sweep would otherwise emit an unbounded
 * list; `eventTotal` keeps the real count visible so a consumer can say how
 * many of how many it is showing.
 */
export const MODEL_ATTRIBUTION_EVENT_LIMIT = 50

export const providerModelAttributionSchema = z.object({
  /** Most recent logical sweep in the selected analytics window for this provider. */
  latestObservation: z.object({
    observedAt: z.string(),
    state: modelEvidenceStateSchema,
  }),
  /** At most the most recent `MODEL_ATTRIBUTION_EVENT_LIMIT` transitions, oldest first. */
  events: z.array(modelAttributionEventSchema),
  /**
   * Every transition observed in the window, including any the cap dropped.
   * `eventTotal > events.length` means the list is truncated. Optional so a
   * newer client can still read an older server's response.
   */
  eventTotal: z.number().int().nonnegative().optional(),
  /**
   * True when the pre-window anchor search hit its scan bound before finding a
   * sweep that observed this provider, so there may be an earlier change this
   * response cannot see. Lets a consumer distinguish "no model change" from
   * "we did not look far enough back". Omitted when the search was conclusive,
   * including when the provider genuinely has no history before the window.
   */
  anchorUnavailable: z.boolean().optional(),
})
export type ProviderModelAttribution = z.infer<typeof providerModelAttributionSchema>

/** Historical observed model evidence keyed by provider. This is not project configuration. */
export const modelAttributionSchema = z.record(z.string(), providerModelAttributionSchema)
export type ModelAttribution = z.infer<typeof modelAttributionSchema>

/**
 * A trailing dated-snapshot suffix — `-2026-03-05` or the compact `-20260305`.
 *
 * Providers pin a release date onto the SAME model (`gpt-5.4` is served as
 * `gpt-5.4-2026-03-05`, `gpt-4o` as `gpt-4o-2024-08-06`), so the suffix names
 * WHEN, not WHAT. A capability tier (`gpt-5.6-sol`) is a different model at a
 * different price and must survive normalization untouched.
 *
 * The rule is therefore derived from the date SHAPE, never from a list of known
 * tier names: an unknown future tier (`-nova`, `-3`, `-2026`) is preserved
 * rather than silently swallowed, which is the safe direction to fail — a
 * preserved tier shows up as a real change the operator can dismiss, a
 * swallowed one is a price change nobody ever sees.
 */
// `-YYYY<sep>MM<sep>DD` where the backreference forces ONE consistent
// separator, so `-2026-0305` / `-202603-05` are not mistaken for stamps.
const DATED_SNAPSHOT_SUFFIX = /-\d{4}(-?)(\d{2})\1(\d{2})$/

/**
 * Collapse a served model id to its top-level identity. A dated snapshot of a
 * model IS that model for attribution purposes, so comparing normalized ids is
 * what stops every provider-side redeploy reading as a model change.
 * Comparison-only: the full served string is what gets stored and displayed.
 */
export function normalizeModelId(model: string): string {
  const trimmed = model.trim()
  const match = DATED_SNAPSHOT_SUFFIX.exec(trimmed)
  if (!match) return trimmed
  const month = Number(match[2])
  const day = Number(match[3])
  // A date-SHAPED suffix still has to be a plausible date. `-9999-99-99` is not
  // a snapshot stamp, so it stays part of the identity.
  if (month < 1 || month > 12 || day < 1 || day > 31) return trimmed
  const base = trimmed.slice(0, match.index)
  // Never normalize a model id away to nothing (`-2026-03-05` alone).
  return base.length > 0 ? base : trimmed
}

/** True when two model ids name the same model, ignoring a dated-snapshot suffix. */
export function modelIdsEquivalent(a: string, b: string): boolean {
  return normalizeModelId(a) === normalizeModelId(b)
}

/**
 * Evidence for what a provider ACTUALLY served, as opposed to what the project
 * configured. Same shape as the configured series so both render through one
 * code path, plus the full un-normalized ids behind the latest observation:
 * change detection runs on normalized ids, forensics needs the raw ones.
 */
export const servedProviderModelAttributionSchema = providerModelAttributionSchema.extend({
  /** Every distinct raw served id behind `latestObservation`, sorted. */
  latestServedModelIds: z.array(modelIdSchema).default([]),
})
export type ServedProviderModelAttribution = z.infer<typeof servedProviderModelAttributionSchema>

export const servedModelAttributionSchema = z.record(z.string(), servedProviderModelAttributionSchema)
export type ServedModelAttribution = z.infer<typeof servedModelAttributionSchema>

/**
 * A provider whose latest configured and served evidence are both known and
 * name DIFFERENT top-level models. A dated snapshot of the configured model is
 * agreement, not a mismatch, so this only fires on a genuine substitution.
 */
export const modelServiceMismatchSchema = z.object({
  observedAt: z.string(),
  configured: modelEvidenceStateSchema,
  served: modelEvidenceStateSchema,
})
export type ModelServiceMismatch = z.infer<typeof modelServiceMismatchSchema>

/** Mention-share metric for one time bucket. Null rate means the competitive
 *  frame had no brand mentions in that bucket, so the share is undefined. */
export const mentionShareBucketMetricSchema = z.object({
  /** Query scope behind this number. `pooled` means the project had no usable identity for a split. */
  scope: z.enum(['non-brand', 'pooled']),
  rate: fraction().nullable(),
  projectMentionSnapshots: z.number().int().nonnegative(),
  competitorMentionSnapshots: z.number().int().nonnegative(),
})
export type MentionShareBucketMetric = z.infer<typeof mentionShareBucketMetricSchema>

/**
 * One time bucket of the citation/mention trend. `byProvider` carries the
 * same metrics computed per provider over the bucket's normalized snapshot
 * set, so the dashboard can plot a line per provider over time.
 */
export const timeBucketSchema = z.object({
  /**
   * SYNTHETIC bucket boundary — the grouping key and the chart's x-axis key.
   * Nothing happened at this instant: it is an internal boundary derived from
   * the window's earliest run, so it is not calendar-aligned and is usually
   * days away from the sweeps it contains. It is monotonic and stable, which
   * is all a key needs to be. NEVER render it as a date to a reader; use
   * `dataStartDate` / `dataEndDate`, which are real observation times.
   */
  startDate: z.string(),
  /** The exclusive end of the same synthetic boundary. Also never a date to render. */
  endDate: z.string(),
  /**
   * Earliest REAL sweep timestamp among the snapshots this bucket aggregates.
   * A moment something actually happened, so it is safe to localize for a
   * viewer — and it is what any date label about this bucket must come from.
   */
  dataStartDate: z.string(),
  /** Latest real sweep timestamp in the bucket. Equals `dataStartDate` when the bucket holds one sweep. */
  dataEndDate: z.string(),
  /**
   * How many distinct sweeps this bucket pools. `> 1` means the plotted point
   * is an aggregate of several runs spread over `dataStartDate`..`dataEndDate`
   * — surface that rather than implying a single reading.
   */
  sweepCount: z.number().int().nonnegative(),
  /** `cited / (total - citationNotMeasured)`; null when no answer in the bucket carries sources. */
  citationRate: fraction().nullable(),
  cited: z.number().int(),
  /** Every answer in the bucket. The base of `mentionRate`. */
  total: z.number().int(),
  /** Answers whose engine returns no sources; outside every cited figure. */
  citationNotMeasured: z.number().int().nonnegative(),
  /** The answers whose sources were checked: the base of `citationRate`. Absent from servers before it existed. */
  citedTotal: z.number().int().nonnegative().optional(),
  queryCount: z.number().int(),
  mentionRate: fraction(),
  mentionedCount: z.number().int(),
  mentionShare: mentionShareBucketMetricSchema,
  byProvider: z.record(z.string(), providerMetricSchema),
  /** Evidence from the exact normalized snapshots that produced each provider rate. */
  modelEvidenceByProvider: z.record(z.string(), modelEvidenceStateSchema).default({}),
  /**
   * Which query-set version the runs in this bucket measured. `null` when the
   * bucket's runs predate basket versioning, were scoped to a subset, or span
   * more than one revision — in each case there is no single set to name, and
   * naming one anyway would be the guess this field exists to remove.
   */
  basketRevision: z.number().int().nullable().default(null),
})
export type TimeBucket = z.infer<typeof timeBucketSchema>

/**
 * One overall trend series' change across the window: the latest bucket's
 * rate minus the first bucket's, each the bucket's own 0..1 rate. This is the
 * change the dashboard's trend head prints beside the latest rate, computed
 * here so the CLI, MCP and Aero read the same number.
 */
export const windowRateChangeSchema = z.object({
  /** The rate of the first bucket that carries this series. */
  first: fraction(z.number().min(0).max(1)),
  /** The rate of the latest bucket that carries this series. */
  latest: fraction(z.number().min(0).max(1)),
  /** `latest - first` in fraction points, rounded to wire precision like the rates it subtracts. */
  delta: fraction(z.number().min(-1).max(1)),
})
export type WindowRateChange = z.infer<typeof windowRateChangeSchema>

/**
 * Change across the window for each overall trend series, keyed by the bucket
 * field it reads. A series is null when fewer than two buckets carry its rate,
 * because one point is not a change. `mentionShare` reads `mentionShare.rate`
 * and `citationRate` reads `citationRate`, each skipping the buckets where the
 * rate is undefined (null), exactly as the chart leaves them unplotted.
 */
export const windowChangeSchema = z.object({
  citationRate: windowRateChangeSchema.nullable(),
  mentionRate: windowRateChangeSchema.nullable(),
  mentionShare: windowRateChangeSchema.nullable(),
})
export type WindowChange = z.infer<typeof windowChangeSchema>

/**
 * A point where the measured query set actually changed, derived from recorded
 * basket revisions rather than from query row timestamps. Unlike
 * `queryChangeEvent` this survives a rename or a remove-then-re-add, because
 * membership is compared by normalized query text.
 */
export const basketChangeEventSchema = z.object({
  revision: z.number().int(),
  /** When the new revision was first recorded. A real instant, safe to render. */
  at: z.string(),
  added: z.array(z.string()),
  removed: z.array(z.string()),
})
export type BasketChangeEvent = z.infer<typeof basketChangeEventSchema>

export const queryChangeEventSchema = z.object({
  date: z.string(),
  delta: z.number().int(),
  label: z.string(),
})
export type QueryChangeEvent = z.infer<typeof queryChangeEventSchema>

/**
 * A point where the engines or models actually measuring this project
 * changed, derived from the `measurementExecutionIdentity` checksum stamped
 * on each plan-aware run at queue time — never inferred from row timestamps.
 * A comparable series is one execution identity; this is where it broke and
 * a new one started, the execution-identity sibling of `basketChangeEvent`.
 * Planless runs carry no identity and never produce one of these.
 */
export const executionIdentityChangeEventSchema = z.object({
  /** When the new identity was first measured — the boundary itself. */
  at: z.string(),
  /** The identity now in effect, starting at `at`. */
  identity: measurementExecutionIdentitySchema,
})
export type ExecutionIdentityChangeEvent = z.infer<typeof executionIdentityChangeEventSchema>

/**
 * When the names the project's competitors are matched by last changed; null
 * when they never did (`readCompetitorIdentityChangedAt` in api-routes): a
 * tracked competitor's curated or stored auto-detected names (a block counts
 * only when it removes a stored name), a detection pass that stored or removed
 * a market-only competitor's learned names, a write that claimed, released or
 * dropped a market-only competitor's learned names (all from the audit trail), or a published revision that renamed a market pin
 * (from the revisions). The competitor landscape reads every one of these
 * names as the project has them now, so every period it reports, including
 * one already reported, was restated at this time: a figure quoted before it
 * may differ from the same period read after it. Analytics mention share and
 * project-frame `visibility-compare` share of voice read only the tracked
 * competitors' names (curated plus auto-detected, minus blocked), so a market
 * pin or learned-name change moves this time without changing those figures.
 * Frozen names (a Simple definition, an Advanced revision's own pins) are
 * never restated. Adding or removing a competitor or a pin is a names change
 * only when it moves a stored or learned name. Absent from a server that predates the
 * field.
 */
export const competitorIdentityChangedAtSchema = z.string().nullable()
  .describe('When the names the project\'s competitors are matched by last changed: a tracked competitor\'s curated or stored auto-detected names (a block counts only when it removes a stored name), a detection pass that stored or removed a market-only competitor\'s learned names, a write that claimed, released or dropped a market-only competitor\'s learned names, or a published revision that renamed a market pin; null if never. The competitor landscape reads every period with the current names, so a figure for any period quoted before this time was restated at this time. Analytics mention share and project-frame visibility-compare share of voice read only tracked competitors\' names, so a market pin or learned-name change moves this time without changing them. Adding or removing a competitor or a pin is a names change only when it moves a stored or learned name.')

/** When the tracked competitor set last changed; null when it never did. */
export const competitorSetChangedAtSchema = z.string().nullable()
  .describe('When the tracked competitor set last changed: a non-empty competitor add, removal, replacement, or discovery promotion. Older replacement audit rows without added/removed fields count conservatively; an identical replacement with both arrays empty does not. Null when the set never changed.')

export const brandMetricsDtoSchema = z.object({
  window: metricsWindowSchema,
  /** Scope that applies even when `buckets` is empty. `pooled` means classification was unavailable. */
  mentionShareScope: z.enum(['non-brand', 'pooled']),
  /**
   * The answers every rate, bucket, change and query-set event in this response
   * reads: `branded` or `non-brand` only, or `all` for both pooled. Mention
   * share is always non-brand, so it is empty under `branded`. A server that
   * predates the field read `all`.
   */
  queryClass: queryClassFilterSchema.default('all'),
  /**
   * Present when the read was narrowed to one topic (`topic=`): every rate,
   * bucket, change and query-set event covers that topic's current queries.
   * A query that left tracking keeps the topic it was in (Unassigned if it
   * had none), so its query-set changes, and any answers of it the trend
   * still holds, stay under exactly one topic.
   */
  topic: queryTopicReadFilterSchema.optional(),
  buckets: z.array(timeBucketSchema),
  overall: providerMetricSchema,
  byProvider: z.record(z.string(), providerMetricSchema),
  trend: trendDirectionSchema,
  mentionTrend: trendDirectionSchema,
  /**
   * Each overall series' change from its first to its latest bucket in this
   * window. A server that predates the field reads as no change to compare.
   */
  windowChange: windowChangeSchema.default(() => ({ citationRate: null, mentionRate: null, mentionShare: null })),
  queryChanges: z.array(queryChangeEventSchema),
  /**
   * Recorded changes to the measured query set inside this window, newest last.
   * Empty for a project whose basket never moved, and for one that has not run
   * since versioning shipped.
   */
  basketChanges: z.array(basketChangeEventSchema).default([]),
  /**
   * Recorded engine/model swaps inside this window, oldest first. A plan run
   * stamps its execution identity at queue time (see `runDtoSchema`'s field
   * of the same name); this is the diffed, chart-ready trail of where that
   * identity actually changed — the "visible break" a comparable-series swap
   * promises. Empty for a project that has never swapped engines/models
   * under a plan, and for one with no plan-aware runs at all.
   */
  executionIdentityChanges: z.array(executionIdentityChangeEventSchema).default([]),
  /**
   * The query-set version the comparable trend line is measured against —
   * the project's current basket. Null when no basket has been recorded yet,
   * which is also when the buckets fall back to the older date heuristic.
   */
  referenceBasketRevision: z.number().int().nullable().default(null),
  /** Window-scoped historical evidence, distinct from any configured provider model. */
  modelAttribution: modelAttributionSchema.default({}),
  /**
   * The PARALLEL series built from what the provider reported serving. It is
   * deliberately not merged into `modelAttribution`: served capture starts at a
   * deploy boundary, so coalescing the two would fabricate a model change on
   * that date for every project. A snapshot with no served id is no observation
   * at all here — same rule as an absent provider — so a window that predates
   * capture is simply empty and `modelAttribution` is untouched.
   */
  servedModelAttribution: servedModelAttributionSchema.default({}),
  /** Providers currently serving a different top-level model than the one configured. */
  modelServiceMismatch: z.record(z.string(), modelServiceMismatchSchema).default({}),
  /**
   * Providers where a model id the project RAN is one the provider can swap for
   * a different underlying model without saying so. Sibling of
   * `modelServiceMismatch`: same `.default({})` back-compat, and the same "this
   * is evidence about the measurement, not project configuration" role. A
   * mismatch is something we OBSERVED; this is something we could never observe
   * from the response, which is exactly why it has to be disclosed from a dated
   * record instead.
   *
   * A provider is present in BOTH exposed states — `known-change` (a dated
   * change landed while the project was running the id) and `no-known-change`
   * (it is on such an id and our hand-maintained list has nothing for its
   * period). The second one carries `knownGoodAsOf` so a surface can say how
   * fresh that knowledge is: a list that has fallen behind produces exactly
   * that state, and letting it read as silence is the failure this field
   * exists to prevent. Empty only for a project entirely on fixed model ids.
   */
  modelPointerChanges: z.record(z.string(), modelPointerChangeDisclosureSchema).default({}),
  /**
   * See `competitorIdentityChangedAtSchema`. The mention share series reads
   * the tracked competitors' current names, so it was restated at this time
   * when the change was to a tracked competitor's names; a market pin or
   * learned-name change moves the time without changing the series.
   */
  competitorIdentityChangedAt: competitorIdentityChangedAtSchema.optional(),
  /** When the tracked competitor set was last changed. */
  competitorSetChangedAt: competitorSetChangedAtSchema.optional(),
})
export type BrandMetricsDto = z.infer<typeof brandMetricsDtoSchema>

export interface GapQuery {
  query: string
  queryId: string
  category: GapCategory
  providers: string[]
  /** Tracked competitors whose domain appeared in the engine's SOURCE LIST for this query. */
  competitorsCiting: string[]
  /**
   * Tracked competitors whose brand appeared in the ANSWER TEXT for this query.
   * A different signal from `competitorsCiting` and never derived from it — the
   * mention lanes (`mentionedQueries` / `mentionGap` / `notMentioned`) are
   * classified by THIS field, the citation lanes by the one above.
   */
  competitorsMentioned: string[]
  /**
   * Distinct sweep time-points in the window. `citedRuns` counts those where an
   * answer cited the project, out of `citedTotalRuns`; `mentionedRuns` is out
   * of `totalRuns`.
   */
  consistency: {
    citedRuns: number
    totalRuns: number
    mentionedRuns: number
    /**
     * Time-points where no answer to the query carried sources, so its
     * citation was not measured. Absent from servers before it existed.
     */
    citationNotMeasuredRuns?: number
    /**
     * Time-points where an answer's sources were checked: the base of
     * `citedRuns`. Absent from servers before it existed, whose base was
     * `totalRuns`.
     */
    citedTotalRuns?: number
  }
}

export interface GapAnalysisDto {
  cited: GapQuery[]
  gap: GapQuery[]
  uncited: GapQuery[]
  /**
   * Queries whose every latest answer carries no sources (a local model has no
   * web access): whether they are cited was never measured, so they are in none
   * of `cited`, `gap` or `uncited`. Their mention lanes are unaffected. Absent
   * from servers before it existed.
   */
  citationNotMeasured?: GapQuery[]
  mentionedQueries: GapQuery[]
  mentionGap: GapQuery[]
  notMentioned: GapQuery[]
  runId: string
  window: MetricsWindow
}

export function emptyGapAnalysis(window: MetricsWindow): GapAnalysisDto {
  return {
    cited: [], gap: [], uncited: [], citationNotMeasured: [],
    mentionedQueries: [], mentionGap: [], notMentioned: [], runId: '', window,
  }
}

/**
 * Per-category source breakdown. `topDomains` stays capped at the top 5 for
 * back-compat with existing consumers; the full ranked, classified list lives
 * on `SourceBreakdownDto.ranked` (see #675).
 */
export const sourceCategoryCountSchema = z.object({
  category: sourceCategorySchema,
  label: z.string(),
  count: z.number().int(),
  /** Share of all cited slots in scope, 0..1 (at wire precision). */
  percentage: fraction(),
  topDomains: z.array(z.object({ domain: z.string(), count: z.number().int() })),
})
export type SourceCategoryCount = z.infer<typeof sourceCategoryCountSchema>

/**
 * One cited domain in a ranked list, tagged with its category + surface class.
 *
 * `count` is the number of answers in scope whose stored source list
 * (`citedDomains` plus `citedUrls`) cites this domain. A domain counts at most
 * once per answer, however many of its pages that answer lists.
 */
export const sourceRankEntrySchema = z.object({
  domain: z.string(),
  /**
   * 1-based position by `count` over the whole scope, before any `limit`.
   * Domains with equal counts share a rank (competition ranking: 1, 2, 2, 4).
   * Optional only so an older server's response still parses.
   */
  rank: z.number().int().positive().optional(),
  count: z.number().int(),
  /** Share of the list's `totalCitedSlots`, 0..1 (at wire precision). */
  percentage: fraction(),
  /**
   * Share of the list's `answerTotal` (every answer in scope whose sources were
   * checked, including answers that cited nothing) that cite this domain, 0..1
   * (at wire precision). Optional only so an older server's response still parses.
   */
  answerShare: fraction().optional(),
  category: sourceCategorySchema,
  label: z.string(),
  surfaceClass: surfaceClassSchema,
  /** Answers citing a configured URL prefix on this host. Absent when none matched.
   * Shared hosts keep their domain class. Each matching answer-domain slot
   * contributes to the own surface roll-up once. */
  ownedUrlAnswers: z.number().int().nonnegative().optional(),
})
export type SourceRankEntry = z.infer<typeof sourceRankEntrySchema>

/** Roll-up of cited slots by actionable surface class (own / competitor / OTA / editorial / other). */
export const surfaceClassCountSchema = z.object({
  surfaceClass: surfaceClassSchema,
  label: z.string(),
  count: z.number().int(),
  /** Share of the list's `totalCitedSlots`, 0..1 (at wire precision). */
  percentage: fraction(),
  /** Distinct hosts contributing to this class. A shared host may occur in multiple classes. */
  domainCount: z.number().int(),
})
export type SurfaceClassCount = z.infer<typeof surfaceClassCountSchema>

/** Domains listed per category in `byCategory[].topDomains`. */
export const SOURCE_CATEGORY_TOP_DOMAIN_LIMIT = 5

/**
 * One source category in a scope, counted in answers. An answer that cites
 * three forum domains counts once, so `answerShare` reads as "the share of
 * answers that cite at least one forum". An answer that cites a forum and a
 * video counts in both rows, so the rows never sum to `answerTotal`.
 */
export const sourceCategoryAnswerCountSchema = z.object({
  category: sourceCategorySchema,
  label: z.string(),
  /** Answers in scope that cite at least one domain of this category. */
  answers: z.number().int(),
  /** `answers` over the list's `answerTotal`, 0..1 (at wire precision). */
  answerShare: fraction(),
  /** Distinct domains of this category cited in scope. */
  domainCount: z.number().int(),
  /** The category's most cited domains, up to `SOURCE_CATEGORY_TOP_DOMAIN_LIMIT`, each with the answers that cite it. */
  topDomains: z.array(z.object({ domain: z.string(), answers: z.number().int() })),
})
export type SourceCategoryAnswerCount = z.infer<typeof sourceCategoryAnswerCountSchema>

/**
 * A ranked list of cited domains over a scope (overall or a single provider),
 * with an explicit rollup of rows outside the page so paging never hides totals:
 *   `entries.length + truncatedDomainCount === domainTotal`
 *   `sum(entries.count) + truncatedCitedSlots === totalCitedSlots`
 *   `sum(bySurfaceClass.count) === totalCitedSlots`  (rollup spans the FULL scope)
 */
export const rankedSourceListSchema = z.object({
  /** Total cited slots in this scope: one per (answer, cited domain) pair. */
  totalCitedSlots: z.number().int(),
  /**
   * Answers in this scope whose sources were checked, including answers that
   * cited nothing. Denominator of `answerShare`. Answers whose engine returns no
   * sources are outside it (see the envelope's `citationNotMeasuredAnswers`).
   */
  answerTotal: z.number().int().optional(),
  /** Answers in this scope whose stored source list names at least one domain. */
  answersWithSources: z.number().int().optional(),
  /** Distinct domains in this scope. */
  domainTotal: z.number().int(),
  /** Ranked domains, desc by count; truncated to the applied limit if any. */
  entries: z.array(sourceRankEntrySchema),
  /** Distinct domains outside this page, including skipped rows (0 when full). */
  truncatedDomainCount: z.number().int(),
  /** Cited slots outside this page, including skipped rows (0 when full). */
  truncatedCitedSlots: z.number().int(),
  /** Surface-class roll-up over the FULL scope (not just `entries`). */
  bySurfaceClass: z.array(surfaceClassCountSchema),
  /**
   * Category mix over the FULL scope, counted in answers: how many answers
   * cite at least one domain of each category, most answers first. A category
   * no answer cites is absent. Optional only so an older server's response
   * still parses.
   */
  byCategory: z.array(sourceCategoryAnswerCountSchema).optional(),
})
export type RankedSourceList = z.infer<typeof rankedSourceListSchema>

/**
 * The `runId` value that reads the project's latest sweep instead of naming a
 * run. With an active measurement plan it is the run the measurement reads
 * display: the newest completed whole-project sweep of the active revision.
 * Without a plan it is the newest completed or partial sweep, every location
 * of a multi-location sweep included.
 */
export const LATEST_RUN_ID = 'latest'

/**
 * What `runId` accepts on the source and competitor reads: one stored run,
 * several separated by commas (a check of several locations is one run each),
 * or `latest` (`LATEST_RUN_ID`).
 */
export const runIdFilterSchema = z.string().trim().min(1)
  .refine(value => parseRunIdFilter(value).length > 0, '"runId" must name a run')

/** Each run id a `runId` filter names, once, in the order given. */
export function parseRunIdFilter(value: string): string[] {
  return [...new Set(value.split(',').map(id => id.trim()).filter(Boolean))]
}

/** Pooled run ids listed per response, newest first. `runCount` always carries the full count. */
export const POOLED_RUN_ID_LIMIT = 50

/** Field paths grouped by what each counts. */
export const sourceBreakdownCountUnitsSchema = z.object({
  /** Answers: one per stored answer in scope. */
  answers: z.array(z.string()),
  /** Distinct domains: one per domain, however many answers cite it. */
  distinctDomains: z.array(z.string()),
  /** One per answer per cited domain. */
  answerDomainPairs: z.array(z.string()),
  runs: z.array(z.string()),
  /** Sweeps: one per sweep, however many per-location runs it fanned out to. Absent from servers before it existed. */
  sweeps: z.array(z.string()).optional(),
})
export type SourceBreakdownCountUnits = z.infer<typeof sourceBreakdownCountUnitsSchema>

/**
 * What each count in a source breakdown counts. Static, so a total of distinct
 * domains is never read as answers or citations. Field paths are relative to
 * each ranked list (`ranked` and every `byProvider` entry) unless they name the
 * envelope.
 */
export const SOURCE_BREAKDOWN_COUNT_UNITS: SourceBreakdownCountUnits = {
  answers: [
    'answerTotal', 'unclassifiedAnswers', 'citationNotMeasuredAnswers', 'answersWithSources', 'entries[].count', 'entries[].ownedUrlAnswers',
    'byCategory[].answers', 'byCategory[].topDomains[].answers', 'overall[].topDomains[].count',
  ],
  distinctDomains: ['domainTotal', 'truncatedDomainCount', 'bySurfaceClass[].domainCount', 'byCategory[].domainCount'],
  answerDomainPairs: ['totalCitedSlots', 'truncatedCitedSlots', 'bySurfaceClass[].count', 'overall[].count'],
  runs: ['runCount'],
  sweeps: ['sweepCount'],
}

/** The most sweeps `lastSweeps` accepts. A longer span is a `window`. */
export const SOURCE_BREAKDOWN_MAX_LAST_SWEEPS = 100

/** How `queryClass` placed each answer in a class. */
export const sourceBreakdownQueryClassBasisSchema = z.enum(['measurement-plan', 'query-text'])
export type SourceBreakdownQueryClassBasis = z.infer<typeof sourceBreakdownQueryClassBasisSchema>

/**
 * Scope filters for `GET /projects/:name/analytics/sources`. `window` and
 * `limit` keep their own long-standing parsing (`parseWindow`, positive int).
 */
export const sourceBreakdownQuerySchema = z.object({
  /** Paging only. Skip this many rows independently in each ranked list. */
  offset: z.string().regex(/^\d+$/).pipe(z.coerce.number<string>().int().nonnegative()).optional(),
  /**
   * One stored answer-visibility run, several separated by commas, or `latest`
   * (`LATEST_RUN_ID`) for the project's latest sweep. Omit to pool every run in
   * the window.
   */
  runId: runIdFilterSchema.optional(),
  /**
   * Branded or non-brand answers only. With an active v2 measurement plan the
   * class comes from each run's frozen plan assignments; otherwise from the
   * project's brand-name classifier over the query text. `all` (the default)
   * pools both classes.
   */
  queryClass: queryClassFilterSchema.optional(),
  /** `false` omits the per-query breakdown (`byQuery`), which is large. Defaults to `true`. */
  includeByQuery: z.enum(['true', 'false', '1', '0']).optional(),
  /**
   * Pool only the newest N sweeps in the window. A multi-location sweep counts
   * once, with every location's run. Cannot be combined with `runId`.
   */
  lastSweeps: integerParameter(z.number().int().positive().max(SOURCE_BREAKDOWN_MAX_LAST_SWEEPS)).optional(),
})
export type SourceBreakdownQuery = z.infer<typeof sourceBreakdownQuerySchema>

/**
 * Where AI engines cite from. Every count is an answer-level credit read from
 * the stored source list (`citedDomains` plus `citedUrls`), so a provider whose
 * raw grounding links are redirect proxies (Gemini) is still counted.
 * `ranked` leads the payload; `byQuery` is last and omitted with
 * `includeByQuery=false`.
 */
export const sourceBreakdownDtoSchema = z.object({
  /** Full ranked + classified cited-domain list across all providers (#675). */
  ranked: rankedSourceListSchema,
  /** Per-provider ranked + classified breakdown, keyed by provider name (#675). */
  byProvider: z.record(z.string(), rankedSourceListSchema),
  /**
   * Providers that answered in scope but whose answers name no resolvable
   * source. They are absent from `byProvider`; listed here so their absence is
   * never read as missing data.
   */
  providersWithoutSources: z.array(z.string()).optional(),
  /**
   * Engines that answered in scope but return no sources at all (a local model
   * has no web access), so whether they cite a domain was never measured. Their
   * answers are outside every count (`citationNotMeasuredAnswers`), and they are
   * absent from `byProvider` and `providersWithoutSources`.
   */
  providersCitationNotMeasured: z.array(z.string()).optional(),
  /**
   * Answers in scope after every filter, across all providers, whose sources
   * were checked. Answers from an engine that returns no sources are counted in
   * `citationNotMeasuredAnswers` instead.
   */
  answerTotal: z.number().int().optional(),
  /**
   * Answers in scope whose engine returns no sources. They cannot cite any
   * domain, so they are excluded from every count, as `unclassifiedAnswers` are.
   */
  citationNotMeasuredAnswers: z.number().int().optional(),
  /** Runs pooled into this response. More than one means several sweeps are pooled. */
  runCount: z.number().int().optional(),
  /**
   * Sweeps pooled into this response. A multi-location sweep counts once,
   * though it adds one run per location to `runCount`. With `lastSweeps` it is
   * below the number asked for when the window holds fewer sweeps.
   */
  sweepCount: z.number().int().optional(),
  /**
   * True when more than one run is pooled: several sweeps, or the per-location
   * runs of one multi-location sweep (they share a timestamp). Every count then
   * sums over all of them, so no single `runId` is the scope.
   */
  pooledAcrossRuns: z.boolean().optional(),
  /**
   * Answers the `queryClass` filter could not place in either class (a run with
   * no frozen v2 plan, an answer with no plan execution, or no query text).
   * They are excluded from every count. Zero when no class filter is applied.
   */
  unclassifiedAnswers: z.number().int().optional(),
  /** Echo of the applied filters. `runId` is echoed as requested, `latest` included; `runIds` holds what it resolved to. */
  filters: z.object({
    runId: z.string().nullable(),
    queryClass: queryClassFilterSchema,
    /** Null when `queryClass` is `all` and no classification was applied. */
    queryClassBasis: z.union([sourceBreakdownQueryClassBasisSchema, z.null()]),
    includeByQuery: z.boolean(),
    /** Null when every sweep in the window is pooled. Absent from servers before it existed. */
    lastSweeps: z.number().int().nullable().optional(),
  }).optional(),
  /**
   * The requested run, or else the latest run in the window (the
   * representative of the newest sweep). Kept for compatibility: on a pooled
   * read (`pooledAcrossRuns`) it is NOT the scope of the counts; `runIds` is.
   * Empty when no run is in scope.
   */
  runId: z.string(),
  /** Every run pooled into the counts, newest first, capped at `POOLED_RUN_ID_LIMIT`; `runCount` is the full count. */
  runIds: z.array(z.string()).optional(),
  /** What each count counts: answers, distinct domains, or answer-domain pairs. See `SOURCE_BREAKDOWN_COUNT_UNITS`. */
  countUnits: sourceBreakdownCountUnitsSchema.optional(),
  window: metricsWindowSchema,
  /** Applied ranked-list limit; null when the full list is returned. */
  limit: z.number().int().nullable(),
  /** Zero-based row offset shared by the overall ranking and each provider list. */
  offset: z.number().int().nonnegative().optional(),
  /** Next offset with the same filters, or null when no ranked rows remain. */
  nextOffset: z.number().int().nonnegative().nullable().optional(),
  /** Legacy category breakdown (top 5 domains per category). */
  overall: z.array(sourceCategoryCountSchema),
  /** Per-query category breakdown keyed by current query text. Omitted with `includeByQuery=false`. */
  byQuery: z.record(z.string(), z.array(sourceCategoryCountSchema)).optional(),
})
export type SourceBreakdownDto = z.infer<typeof sourceBreakdownDtoSchema>

const gapQuerySchema = z.object({
  query: z.string(), queryId: z.string(), category: gapCategorySchema,
  providers: z.array(z.string()), competitorsCiting: z.array(z.string()), competitorsMentioned: z.array(z.string()),
  consistency: z.object({
    citedRuns: z.number(), totalRuns: z.number(), mentionedRuns: z.number(),
    citationNotMeasuredRuns: z.number().optional(), citedTotalRuns: z.number().optional(),
  }),
}) satisfies z.ZodType<GapQuery>

export const gapAnalysisDtoSchema = z.object({
  cited: z.array(gapQuerySchema), gap: z.array(gapQuerySchema), uncited: z.array(gapQuerySchema),
  citationNotMeasured: z.array(gapQuerySchema).optional(),
  mentionedQueries: z.array(gapQuerySchema), mentionGap: z.array(gapQuerySchema), notMentioned: z.array(gapQuerySchema),
  runId: z.string(), window: metricsWindowSchema,
}) satisfies z.ZodType<GapAnalysisDto>

export const analyticsReportSchema = z.object({
  metrics: brandMetricsDtoSchema, gaps: gapAnalysisDtoSchema, sources: sourceBreakdownDtoSchema,
})
export type AnalyticsReport = z.infer<typeof analyticsReportSchema>

/**
 * Historical competitor landscape, calculated only from persisted answer and
 * source evidence. `shareOfVoice` is percentage points (0..100), never a
 * fractional ratio: `37.5` means 37.5% of the named competitive credits.
 */
export const competitorLandscapeSurfaceClassSchema = z.enum([
  'own',
  'direct-competitor',
  'ota-aggregator',
  'editorial-media',
  'other',
  'unknown',
])
export type CompetitorLandscapeSurfaceClass = z.infer<typeof competitorLandscapeSurfaceClassSchema>

export const competitorLandscapeScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('project') }).strict(),
  z.object({ kind: z.literal('group'), groupKey: z.string().trim().min(1) }).strict(),
  z.object({ kind: z.literal('all-markets') }).strict(),
])
export type CompetitorLandscapeScope = z.infer<typeof competitorLandscapeScopeSchema>

export const competitorLandscapeQueryClassSchema = z.enum(['all', 'branded', 'non-brand'])
export type CompetitorLandscapeQueryClass = z.infer<typeof competitorLandscapeQueryClassSchema>

/** Explicitly selects the Advanced Measurement aggregate; it is never an implicit project fallback. */
export const competitorLandscapeModeSchema = z.enum(['project', 'all-markets'])
export type CompetitorLandscapeMode = z.infer<typeof competitorLandscapeModeSchema>

/** Route query filters. `groupKey` scopes an Advanced Measurement market. */
export const competitorLandscapeQuerySchema = z.object({
  window: metricsWindowSchema.optional(),
  /** Optional inclusive UTC lower bound (`YYYY-MM-DD`). Overrides `window` when supplied. */
  from: calendarDateSchema.optional(),
  /** Optional inclusive UTC upper bound (`YYYY-MM-DD`). Includes the whole UTC day. */
  to: calendarDateSchema.optional(),
  groupKey: z.string().trim().min(1).optional(),
  scope: competitorLandscapeModeSchema.optional(),
  provider: z.string().trim().min(1).optional(),
  /** Exact requested model ID; provider is required to disambiguate model names. */
  model: modelIdSchema.optional(),
  /** Opt-in agent comparison; the default landscape remains pooled. */
  groupBy: z.literal('model').optional(),
  queryClass: competitorLandscapeQueryClassSchema.optional(),
  location: z.string().trim().min(1).optional(),
  /** One stored answer-visibility run, several separated by commas, or `latest` (`LATEST_RUN_ID`) for the project's latest sweep. Omit to pool every run in the window. */
  runId: runIdFilterSchema.optional(),
  /** Answer evidence where no frozen target Property (or Simple project brand) was mentioned. */
  answers: z.enum(['all', 'not-mentioned']).optional(),
  /** A competitor's domain. Adds `namedInstead` to the response and changes no count. */
  namedInstead: z.string().trim().min(1).optional(),
}).strict().superRefine((value, context) => {
  if (value.scope === 'all-markets' && value.groupKey !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['groupKey'],
      message: 'groupKey cannot be combined with scope=all-markets',
    })
  }
  if (value.model !== undefined && value.provider === undefined) {
    context.addIssue({
      code: 'custom',
      path: ['provider'],
      message: 'provider is required when filtering by model',
    })
  }
  if (value.from !== undefined && value.to !== undefined && value.from > value.to) {
    context.addIssue({
      code: 'custom',
      path: ['to'],
      message: 'to must be on or after from',
    })
  }
})
export type CompetitorLandscapeQuery = z.infer<typeof competitorLandscapeQuerySchema>

/** One project, pinned, observed, or non-competitive source identity. */
export const competitorLandscapeRowSchema = z.object({
  domain: z.string().trim().min(1),
  label: z.string().trim().min(1),
  surfaceClass: competitorLandscapeSurfaceClassSchema,
  pinned: z.boolean(),
  /** One answer-text match at most per result. */
  mentionCount: z.number().int().nonnegative(),
  /**
   * Percentage points (0..100). Null outside the competitive denominator, and
   * null for any selection that pools query classes: a brand wins its own
   * branded queries by definition, so a pooled ratio flatters the project and
   * buries every competitor. Counts stay populated either way.
   */
  shareOfVoice: percent(z.number().min(0).max(100)).nullable(),
  /** One source-list credit at most per result. Independent of mentions. */
  citationCount: z.number().int().nonnegative(),
  /** Answer-text result count behind the mention field. */
  answeredResults: z.number().int().nonnegative(),
  firstSeenAt: z.string().datetime().nullable(),
  lastSeenAt: z.string().datetime().nullable(),
  sampleUrls: z.array(z.string().url()).max(3),
}).strict()
export type CompetitorLandscapeRow = z.infer<typeof competitorLandscapeRowSchema>

export const competitorLandscapeEvidenceSchema = z.object({
  answeredResults: z.number().int().nonnegative(),
  /** Results that listed a source. Never the base of a cited rate: an answer that lists none cited nobody. */
  sourceResults: z.number().int().nonnegative(),
  /**
   * Results whose engine returns sources, whether or not they listed any: the
   * base of every cited rate, as in the visibility report. Absent from servers
   * before it existed.
   */
  citationMeasuredResults: z.number().int().nonnegative().optional(),
  missingAnswerTextResults: z.number().int().nonnegative(),
  /** Project plus direct-competitor named credits behind SOV. */
  mentionCredits: z.number().int().nonnegative(),
  /** Citation captures that cannot prove a complete source list; never inferred as misses. */
  incompleteSourceResults: z.number().int().nonnegative(),
  /** Stored probe snapshots intentionally omitted from every landscape metric. */
  excludedProbeResults: z.number().int().nonnegative(),
  /** Stored snapshots from queued/running/failed/cancelled runs omitted from every metric. */
  excludedNonCompletedResults: z.number().int().nonnegative(),
}).strict()
export type CompetitorLandscapeEvidence = z.infer<typeof competitorLandscapeEvidenceSchema>

/** Field paths grouped by what each counts. */
export const competitorLandscapeCountUnitsSchema = z.object({
  /** Answers: one per stored answer in scope. */
  answers: z.array(z.string()),
  /** Distinct names written in answer text, however many answers name each. */
  distinctNames: z.array(z.string()),
  runs: z.array(z.string()),
}).strict()
export type CompetitorLandscapeCountUnits = z.infer<typeof competitorLandscapeCountUnitsSchema>

/**
 * What each landscape count counts. Static, so a total of distinct names is
 * never read as answers. Field paths are relative to each row, `evidence`, or
 * the envelope (and each model group).
 */
export const COMPETITOR_LANDSCAPE_COUNT_UNITS: CompetitorLandscapeCountUnits = {
  answers: ['mentionCount', 'citationCount', 'answeredResults', 'evidence.sourceResults', 'evidence.citationMeasuredResults', 'observedNames[].answerCount'],
  distinctNames: ['observedNamesTotal'],
  runs: ['runCount'],
}

export const COMPETITOR_LANDSCAPE_MODEL_GROUP_LIMIT = 50
/** Observed answer-text names returned per landscape (and per model group); `observedNamesTotal` carries the full count. */
export const COMPETITOR_LANDSCAPE_OBSERVED_NAME_LIMIT = 50

/** A measured provider/requested-model population, not an equal-weight or matched-query comparison. */
export const competitorLandscapeModelGroupSchema = z.object({
  ...shareOfVoiceContextFields,
  comparison: z.array(z.object({ domain: z.string(), mentions: z.number().int().nonnegative() })).optional(),
  /** Names written in the answer text (not cited sources), top `COMPETITOR_LANDSCAPE_OBSERVED_NAME_LIMIT` by answer count. */
  observedNames: z.array(z.object({ name: z.string(), answerCount: z.number().int().nonnegative() })).optional(),
  /** Distinct observed names before the cap. Greater than `observedNames.length` when the list was cut. */
  observedNamesTotal: z.number().int().nonnegative().optional(),
  provider: z.string().trim().min(1),
  /** Null preserves historical observations with unknown requested model identity. */
  model: modelIdSchema.nullable(),
  /** Raw upstream-reported identity; never filled from the requested model or current settings. */
  servedModels: modelEvidenceStateSchema,
  snapshotCount: z.number().int().positive(),
  project: competitorLandscapeRowSchema,
  pinned: z.array(competitorLandscapeRowSchema),
  observed: z.array(competitorLandscapeRowSchema),
  otherSources: z.array(competitorLandscapeRowSchema),
  evidence: competitorLandscapeEvidenceSchema,
  /** Per-group ranked-row truncation; all pins and full-population denominators remain included. */
  truncated: z.boolean(),
}).strict()
export type CompetitorLandscapeModelGroup = z.infer<typeof competitorLandscapeModelGroupSchema>

export const competitorLandscapeModelComparisonSchema = z.object({
  basis: z.literal('requested-model'),
  groups: z.array(competitorLandscapeModelGroupSchema).max(COMPETITOR_LANDSCAPE_MODEL_GROUP_LIMIT),
  totalGroups: z.number().int().nonnegative(),
  /** Groups sort by provider and requested model. Use provider/model filters to narrow a truncated result. */
  truncated: z.boolean(),
}).strict()
export type CompetitorLandscapeModelComparison = z.infer<typeof competitorLandscapeModelComparisonSchema>

/** Ranked historical discovery rows and rival series are bounded. Pinned summary rows stay complete. */
export const COMPETITOR_LANDSCAPE_RANKED_ROW_LIMIT = 100

const competitorLandscapeTrendSchema = z.object({
  /** Older checks, sibling IDs or additional rivals were omitted. Shares still use the full comparison set. */
  truncated: z.boolean(),
  /** Newest whole sweeps in chronological order, using the same competitor set as the window. */
  points: z.array(z.object({
    runId: z.string(),
    /** For a multi-location Simple sweep, contributing run IDs starting with its representative. */
    runIds: z.array(z.string()).max(POOLED_RUN_ID_LIMIT).optional(),
    createdAt: z.string(),
    /** False at the start and across changes or gaps in comparable evidence. */
    comparableToPrevious: z.boolean(),
    mentionCredits: z.number().int().nonnegative(),
    /** Results with answer prose in this check; the valid mention denominator. */
    answeredResults: z.number().int().nonnegative(),
    /** Results carrying any source-domain or source-URL evidence in this check. */
    sourceResults: z.number().int().nonnegative(),
    /** Results in this check whose engine returns sources: the base of its cited rates. Absent from servers before it existed. */
    citationMeasuredResults: z.number().int().nonnegative().optional(),
    /** The project first, then rivals. No credits means all shares are null. */
    brands: z.array(competitorLandscapeRowSchema.pick({
      domain: true, mentionCount: true, citationCount: true, shareOfVoice: true,
    })).max(1 + COMPETITOR_LANDSCAPE_RANKED_ROW_LIMIT),
  }).strict()).max(POOLED_RUN_ID_LIMIT),
}).strict()

export const competitorLandscapeResponseSchema = z.object({
  ...shareOfVoiceContextFields,
  comparison: z.array(z.object({ domain: z.string(), mentions: z.number().int().nonnegative() })).optional(),
  /** Names written in the answer text (not cited sources), top `COMPETITOR_LANDSCAPE_OBSERVED_NAME_LIMIT` by answer count. */
  observedNames: z.array(z.object({ name: z.string(), answerCount: z.number().int().nonnegative() })).optional(),
  /** Distinct observed names before the cap. Greater than `observedNames.length` when the list was cut. */
  observedNamesTotal: z.number().int().nonnegative().optional(),
  answerSelection: z.object({
    answers: z.literal('not-mentioned'),
    /** Stored answers in the selected scope before filtering. */
    populationSize: z.number().int().nonnegative(),
    answerCount: z.number().int().nonnegative(),
    unknownMentionAnswers: z.number().int().nonnegative(),
  }).strict().optional(),
  window: metricsWindowSchema,
  scope: competitorLandscapeScopeSchema,
  project: competitorLandscapeRowSchema,
  /** Explicit/custom competitors, preserved even with zero observations. */
  pinned: z.array(competitorLandscapeRowSchema),
  /** Stored-discovery direct competitors, ordered by historical mention share. */
  observed: z.array(competitorLandscapeRowSchema),
  /** Aggregators, editorial, unknown, and other cited sources; never share-of-voice competitors. */
  otherSources: z.array(competitorLandscapeRowSchema),
  evidence: competitorLandscapeEvidenceSchema,
  /** Present only when groupBy=model; pooled fields remain available and unchanged. */
  modelComparison: competitorLandscapeModelComparisonSchema.optional(),
  /** Present only for Advanced market reads; active metrics stay frozen while draft pins remain pending publish. */
  marketState: z.object({
    activeRevision: z.number().int().positive(),
    draft: z.object({
      etag: z.string().trim().min(1),
      /** Draft-only market identities included in `pinned` for this response. */
      pendingCompetitorDomains: z.array(z.string().trim().min(1)),
    }).strict().nullable(),
  }).strict().nullable(),
  /** Echoes all applied filters so a client never mistakes a scoped reading for a project-wide one. */
  filters: z.object({
    scope: competitorLandscapeModeSchema,
    groupKey: z.string().nullable(),
    provider: z.string().nullable(),
    model: modelIdSchema.optional(),
    groupBy: z.literal('model').optional(),
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
    queryClass: competitorLandscapeQueryClassSchema,
    location: z.string().nullable(),
    runId: z.string().nullable(),
    answers: z.enum(['all', 'not-mentioned']).optional(),
  }).strict(),
  /** True when ranked observed/source lists exceed the server cap; pinned rows are never dropped. */
  truncated: z.boolean(),
  /** Runs whose answers are counted here. More than one means the counts pool several runs. */
  runCount: z.number().int().nonnegative().optional(),
  /** The runs behind `runCount`, newest first, capped at `POOLED_RUN_ID_LIMIT`. */
  runIds: z.array(z.string()).optional(),
  /**
   * The newest check counted here, with every run it is made of (one per location). A run of
   * chosen queries stands in only until a whole check exists. Absent when nothing is counted.
   */
  latestCheck: z.object({ createdAt: z.string(), runIds: z.array(z.string()).min(1) }).strict().optional(),
  /**
   * For the competitor `namedInstead` asked about: every query with a counted answer that named it
   * and not the project, and the engines that did. By the same names as `mentionCount`, uncapped.
   */
  namedInstead: z.object({
    domain: z.string(),
    queries: z.array(z.object({ query: z.string(), providers: z.array(z.string()).min(1) }).strict()),
  }).strict().optional(),
  /** Per-check mention share on measured, single-class window reads. */
  trend: competitorLandscapeTrendSchema.optional(),
  /** What each count counts: answers or distinct names. See `COMPETITOR_LANDSCAPE_COUNT_UNITS`. */
  countUnits: competitorLandscapeCountUnitsSchema.optional(),
  competitorIdentityChangedAt: competitorIdentityChangedAtSchema.optional(),
  /** When the tracked competitor set was last changed. */
  competitorSetChangedAt: competitorSetChangedAtSchema.optional(),
  /** True when either competitor change marker is newer than the oldest run counted by this exact response. */
  competitorListRestated: z.boolean().optional(),
}).strict()
export type CompetitorLandscapeResponse = z.infer<typeof competitorLandscapeResponseSchema>

/**
 * Resolve a caller-supplied window label. An absent (or empty) value means the
 * caller asked for no window at all and gets the full history.
 *
 * An UNRECOGNISED value is rejected. It used to fall back to `all`, which meant
 * `--window 60d` returned every row ever stored while the caller believed it
 * had a 60-day window: a wrong number with no signal attached to it. Failing
 * loudly is the only way the caller can tell.
 */
export function parseWindow(value?: string): MetricsWindow {
  return parseWindowIn(value, WINDOW_SETS.metrics, { fallback: 'all' })
}

export function windowCutoff(window: string): string | null {
  if (window === 'all') return null
  const days = windowDays(window)
  const d = new Date()
  d.setDate(d.getDate() - days)
  return d.toISOString()
}

/** A `YYYY-MM-DD` calendar date. Anything else is not a date this API accepts. */
const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/**
 * Validate one range boundary. Both the shape and the date itself are checked:
 * a stored `date` column is compared as TEXT, so `2026-02-30` would not error,
 * it would silently define a range nobody asked for.
 */
function parseBoundaryDate(value: string | undefined, field: 'startDate' | 'endDate'): string | null {
  if (value === undefined || value === '') return null
  const trimmed = value.trim()
  const invalid = () => validationError(`Invalid ${field} "${value}". Expected a calendar date as YYYY-MM-DD.`)
  if (!CALENDAR_DATE_PATTERN.test(trimmed)) throw invalid()
  const parsed = new Date(`${trimmed}T00:00:00Z`)
  // `2026-02-30` parses by rolling over into March, so round-tripping is what
  // separates a real date from a well-shaped impossible one.
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) throw invalid()
  return trimmed
}

export interface DateRangeInput {
  /** Inclusive lower bound as `YYYY-MM-DD`. Wins over `window`. */
  startDate?: string
  /** Inclusive upper bound as `YYYY-MM-DD`. */
  endDate?: string
  /** Rolling window label, applied only when no `startDate` was supplied. */
  window?: string
}

export interface ResolvedDateRange<TWindow extends string = MetricsWindow> {
  /**
   * Inclusive lower bound as `YYYY-MM-DD`, or null for an open lower bound.
   * The explicit `startDate` when one was supplied, otherwise the window's
   * rolling cutoff.
   */
  startDate: string | null
  /** Inclusive upper bound as `YYYY-MM-DD`, or null for an open upper bound. */
  endDate: string | null
  /** The parsed window. Only reflected in `startDate` when no explicit `startDate` was given. */
  window: TWindow
  /**
   * True when the caller named at least one boundary itself. Callers that keep
   * per-window precomputed rollups need this: such a rollup answers a rolling
   * window, never an arbitrary calendar range.
   */
  explicitDates: boolean
}

/**
 * Resolve `startDate` / `endDate` / `window` into one inclusive date range.
 *
 * Explicit dates win: `window` only computes a cutoff when no `startDate` was
 * supplied. A rolling window cannot name a calendar month, which is why every
 * monthly total previously had to be hand-filtered out of a wider pull.
 */
export function resolveDateRange(input: DateRangeInput): ResolvedDateRange
export function resolveDateRange<const T extends readonly string[]>(input: DateRangeInput, windows: T): ResolvedDateRange<T[number]>
export function resolveDateRange(input: DateRangeInput, windows: readonly string[] = WINDOW_SETS.metrics): ResolvedDateRange<string> {
  const window = parseWindowIn(input.window, windows, { fallback: 'all' })
  const startDate = parseBoundaryDate(input.startDate, 'startDate')
  const endDate = parseBoundaryDate(input.endDate, 'endDate')
  if (startDate && endDate && startDate > endDate) {
    throw validationError(`Invalid date range: startDate "${startDate}" must be on or before endDate "${endDate}".`)
  }
  const cutoff = startDate ? null : windowCutoff(window)?.slice(0, 10) ?? null
  return {
    startDate: startDate ?? cutoff,
    endDate,
    window,
    explicitDates: startDate !== null || endDate !== null,
  }
}
