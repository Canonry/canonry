import { sentimentOverviewSchema, type SentimentOverview } from './sentiment.js'
import { z } from 'zod'
import { fraction, percent } from './ratio-unit.js'
import { citationStateSchema, latestProjectRunDtoSchema } from './run.js'
import type { LatestProjectRunDto } from './run.js'
import { projectDtoSchema } from './project.js'
import type { ProjectDto } from './project.js'
import { gbpReviewOriginSchema } from './gbp.js'
import { insightSeveritySchema } from './intelligence.js'
import type { HealthSnapshotDto, InsightDto } from './intelligence.js'
import { queryClassSchema } from './query-class.js'
import { projectSearchSnapshotMeasurementSchema, projectSearchTargetCitationStateSchema } from './snapshot-attribution.js'
export * from './snapshot-attribution.js'
import { socialMonitorPlatformSchema } from './social-monitoring.js'
import { visibilityReportPopulationClassSchema, visibilityReportRateSchema, visibilityReportSelectionSchema } from './visibility-report.js'

// One-call summary for "how is project X doing?". The shape stays stable so
// agents can build prompts on it without falling back to four list endpoints.
export interface ProjectOverviewQueryCountsDto {
  totalQueries: number
  citedQueries: number
  /** Queries whose sources were checked and none cited the project. */
  notCitedQueries: number
  /**
   * `citedQueries` over the queries whose sources were checked (`totalQueries
   * - citationNotMeasuredQueries`). Null when no answer carried sources.
   */
  citedRate: number | null
  /** Queries none of whose answers carries sources; neither cited nor not cited. */
  citationNotMeasuredQueries: number
  // Mention is a distinct signal from cited (see AGENTS.md "Vocabulary"): a
  // query is `mentioned` when its brand/domain appears in the AI answer text
  // (`answerMentioned`) on at least one snapshot — computed independently of
  // `cited`, never derived from it. Mirrors the cited triplet above.
  mentionedQueries: number
  notMentionedQueries: number
  mentionRate: number
}

export interface ProjectOverviewProviderEntryDto {
  provider: string
  /** `cited / (total - citationNotMeasured)`; null when none of the engine's answers carries sources. */
  citedRate: number | null
  cited: number
  total: number
  /** Answers whose engine returns no sources, left out of `citedRate`. */
  citationNotMeasured: number
}

// `since` is the createdAt of the run before `latestRun`, so callers can render
// "2 of 8 queries transitioned since the previous sweep" without a second
// fetch. Null when no prior run exists.
export interface ProjectOverviewTransitionsDto {
  since: string | null
  gained: number
  lost: number
  emerging: number
}

// Tone used by the dashboard, CLI human output, and any agent rendering the
// overview. The server is the source of truth — clients map to colors/icons
// per their surface but never recompute the tone themselves.
export type MetricTone = 'positive' | 'caution' | 'negative' | 'neutral'

// One score gauge — used for visibility, gap queries, index coverage,
// competitor pressure, and run status. `value` is presentational so the same
// string renders in CLI, dashboard gauges, and report HTML: a ratio gauge
// sends its share already formatted with `formatPercent` ("66.7%"), a count
// gauge sends the count ("3"), and a gauge with nothing to measure sends a
// label ("No data"). `progress` is the 0–100 numeric used by progress rings,
// at wire precision; absent for gauges that aren't ratio-based.
export interface ScoreSummaryDto {
  label: string
  value: string
  delta: string
  tone: MetricTone
  description: string
  tooltip?: string
  trend: number[]
  progress?: number
  providerCoverage?: string
}

// The score gauges shown at the top of the project page. Each is a
// `ScoreSummaryDto` so the SPA renders them with one component and the CLI
// formats them with one helper.
//
// `mention` is the dashboard's primary metric — what most operators care
// about (did the AI actually say my brand?). `visibility` is the legacy
// citation-source metric, kept as a secondary tile for analysts who track
// source-list presence.
export interface ProjectOverviewScoresDto {
  /** Legacy pooled gauge. New headlines use ProjectOverviewDto.mentionCoverage. */
  mention: ScoreSummaryDto
  /** Secondary tile — % of tracked queries whose answer cited the domain in its source list. */
  visibility: ScoreSummaryDto
  /** Mention Share — head-to-head competitive metric: of brand mentions in
   *  answer text across the run (project + tracked competitors), the % that
   *  were the project. Replaces the misleading "Share of Voice" metric. */
  mentionShare: MentionShareDto
  /** Tracked queries where a competitor is cited but the project is not. */
  gapQueries: ScoreSummaryDto
  /** Mention-side sibling of `gapQueries`: competitor surfaces in the answer but the project brand never does. */
  mentionGaps: ScoreSummaryDto
  indexCoverage: ScoreSummaryDto
  competitorPressure: ScoreSummaryDto
  runStatus: ScoreSummaryDto
}

export interface MentionShareCompetitorRowDto {
  domain: string
  mentionSnapshots: number
  /** % of competitive total, 0..100 at wire precision. Sums to ~100 across rows. */
  shareOfCompetitiveTotal: number
}

/** One brand in the head-to-head: the project's row or one tracked competitor. */
export interface MentionShareRankingRowDto {
  kind: 'project' | 'competitor'
  /** The tracked competitor's domain. Null on the project's row. */
  domain: string | null
  mentionSnapshots: number
  /** `mentionSnapshots / combinedMentionSnapshots` as a 0..1 fraction. Sums to 1 across a ranking. */
  share: number
}

export interface MentionShareBreakdownDto {
  projectMentionSnapshots: number
  competitorMentionSnapshots: number
  /** `project + competitor` mention snapshots: the denominator of `score` and of every `ranking` share. */
  combinedMentionSnapshots: number
  perCompetitor: MentionShareCompetitorRowDto[]
  /**
   * The project and every tracked competitor (zero-mention ones included),
   * most mentioned first, ties listing the project first. Empty when there is
   * no head-to-head: no tracked competitors, or no brand named in this class.
   */
  ranking: MentionShareRankingRowDto[]
  snapshotsWithAnswerText: number
  snapshotsTotal: number
  /** `project / (project + competitor)` as 0..100 at wire precision, or null when nothing in this class was named. */
  score: number | null
}

/** Which query class `MentionShareDto.breakdown` covers. `pooled` appears only
 *  when the project has no usable brand alias to classify its queries by. */
export type MentionShareScopeDto = 'non-brand' | 'pooled'

/** Mention Share — `ScoreSummaryDto` plus a structured breakdown so the
 *  dashboard can render a per-competitor table without parsing prose.
 *
 *  `breakdown` is NON-BRAND queries only. Branded queries name the project, so
 *  it is mentioned on ~all of them and a competitor structurally cannot be;
 *  sharing one denominator lets branded recall carry the category figure and
 *  inverts the ranking. They stay visible under `branded`, never pooled in. */
export interface MentionShareDto extends ScoreSummaryDto {
  breakdown: MentionShareBreakdownDto
  scope: MentionShareScopeDto
  branded: MentionShareBreakdownDto
}

// Gained / lost since the previous comparable run. The surrounding field name
// (`citationMovement` or `mentionMovement`) names the signal; this shared shape
// never implies one from the other.
export interface MovementSummaryDto {
  gained: number
  lost: number
  tone: MetricTone
  hasPreviousRun: boolean
  /** Query strings that newly gained the named signal. Empty when no query-text lookup was provided to the builder. */
  gainedQueries?: string[]
  /** Query strings that lost the named signal. */
  lostQueries?: string[]
}

/** Describes whether latest-vs-previous movement compares the same tracked
 *  query basket. Movement counts are always computed over the intersection of
 *  both baskets; added and removed queries are reported separately so clients
 *  never present cohort churn as a signal gain or loss. */
export interface MovementComparisonDto {
  hasPreviousRun: boolean
  /** True only when both sweeps contain the same non-empty query set. */
  comparable: boolean
  querySetChanged: boolean
  previousRunAt: string | null
  currentQueryCount: number
  previousQueryCount: number
  comparableQueryCount: number
  addedQueryCount: number
  removedQueryCount: number
  /** Added query text, sorted alphabetically. May be shorter than the count if a historical query cannot be resolved. */
  addedQueries: string[]
  /** Removed query text, sorted alphabetically. May be shorter than the count if a historical query cannot be resolved. */
  removedQueries: string[]
}

// Per-competitor row for the overview's competitor list. Distinct from the
// `competitorLandscape` shape used by the report — narrower, no per-page
// breakdown. `id` is stable across calls (uses the competitor row id when
// available, falls back to a deterministic suffix).
export interface ProjectOverviewCompetitorDto {
  id: string
  domain: string
  /** Operator-curated answer-text names for this competitor (display only). */
  aliases?: string[]
  /**
   * Names detected from the project's stored answers, minus blocked ones
   * (display only; matched like curated aliases). Names only: the evidence
   * behind each is on `CompetitorDto.autoAliases`.
   */
  autoAliasNames?: string[]
  citationCount: number
  totalQueries: number
  pressureLabel: 'None' | 'Low' | 'Moderate' | 'High'
  citedQueries: string[]
}

// Per-(provider, model) score from the latest run. Different from
// `ProjectOverviewProviderEntryDto`, which is per-provider only.
export interface ProjectOverviewProviderScoreDto {
  provider: string
  model: string | null
  /**
   * `cited` over the latest run's answers whose sources were checked
   * (`total - citationNotMeasured`), as 0..100 at wire precision. Null when
   * none was: the engine returns no sources, so its citations were not measured.
   */
  score: number | null
  cited: number
  /** Every answer in the latest run, measured for citation or not. */
  total: number
  /** Answers whose engine returns no sources; out of `score` entirely. */
  citationNotMeasured: number
  /** Per-recent-run citation rate (0-100, at wire precision) for this (provider, model), oldest first. Up to 12 points. Omitted when only a single run exists. */
  trend?: number[]
}

// Item in the "look at this" queue at the top of the dashboard. `href` is
// relative to the SPA's basePath; CLI consumers can ignore it.
export interface AttentionItemDto {
  id: string
  tone: MetricTone
  title: string
  detail: string
  actionLabel: string
  href: string
}

// Per-run point used for sparklines in the overview. One entry per run in
// the history window (newest first or oldest first — see endpoint docs).
// Carries both signals per run (see AGENTS.md "Vocabulary"): `cited*` counts
// queries whose answer cited the domain, `mentioned*` counts queries whose
// answer text mentioned the brand. They are independent — never derive one
// from the other — so the portfolio sparkline can track whichever the
// headline metric uses.
export interface RunHistoryPointDto {
  runId: string
  createdAt: string
  citedCount: number
  /** Queries the run answered: the base for `mentionRate`. */
  totalCount: number
  /** Queries none of whose answers carries sources; out of `citationRate`. */
  citationNotMeasuredCount: number
  /**
   * `citedCount` over `totalCount - citationNotMeasuredCount` (0..100). Null
   * when the run answered queries but none carried sources; 0 for a run with
   * no answers.
   */
  citationRate: number | null
  mentionedCount: number
  mentionRate: number
  status: string
}

/** One row in the "Track new queries" panel — a GSC query the project is
 *  already getting impressions for that isn't in the tracked basket yet.
 *  Pre-ranked and copy-built server-side so the dashboard, CLI, and any
 *  agent surface render the same suggestion verbatim. */
export interface SuggestedQueryDto {
  query: string
  impressions: number
  clicks: number
  avgPosition: number
  /** Operator-facing rationale ("5.0K impressions · ranks #6 on Google"). */
  reason: string
}

export interface SuggestedQueriesSummaryDto {
  rows: SuggestedQueryDto[]
  /** Eligible candidates (post-impression-floor, post-tracked-filter) before
   *  the `rows` array was truncated to the display limit. Lets the UI render
   *  "showing 10 of 47" when more suggestions exist than fit. */
  totalCandidates: number
  /** GSC queries dropped because the basket already covers them. Powers the
   *  small subtitle copy on the panel. */
  skippedAlreadyTracked: number
}

/**
 * Class label for the overview's query-level figures. They count tracked
 * queries with branded and non-brand in one denominator, so none of them is a
 * non-brand (or branded) figure. `scores.mentionShare` is the one class-split
 * figure and is not listed.
 */
export interface ProjectOverviewQueryClassScopeDto {
  queryClass: 'all'
  /** The overview fields that pool both classes. */
  figures: string[]
  note: string
}

export const PROJECT_OVERVIEW_QUERY_CLASS_SCOPE: ProjectOverviewQueryClassScopeDto = {
  queryClass: 'all',
  figures: [
    'queryCounts', 'providers', 'transitions',
    'scores.mention', 'scores.visibility', 'scores.gapQueries', 'scores.mentionGaps', 'scores.competitorPressure',
    'movementSummary', 'citationMovement', 'mentionMovement', 'movementComparison',
    'competitors', 'providerScores', 'runHistory',
  ],
  note: 'These legacy figures pool branded and non-brand queries in one denominator. mentionCoverage and scores.mentionShare preserve separate class populations.',
}

/** Class-separated answer coverage, shared with the detailed visibility report. */
export const projectOverviewMentionCoverageSchema = z.object({
  selection: visibilityReportSelectionSchema,
  populations: z.array(z.object({
    queryClass: visibilityReportPopulationClassSchema,
    queryCount: z.number().int().nonnegative(),
    answerCount: z.number().int().nonnegative(),
    mentionCoverage: visibilityReportRateSchema,
    citationCoverage: visibilityReportRateSchema,
  }).strict()),
}).strict()
export type ProjectOverviewMentionCoverageDto = z.output<typeof projectOverviewMentionCoverageSchema>

export interface ProjectOverviewDto {
  /** Next enabled, project-wide AI Visibility check. Older servers omit this field. */
  nextVisibilityCheckAt?: string | null
  /** Frozen favorable scores retain separate branded and non-brand populations. */
  sentiment?: SentimentOverview
  /** Non-brand is the headline; branded and unknown retain separate denominators.
   * Optional only for older servers. Never substitute the pooled scores.mention. */
  mentionCoverage?: ProjectOverviewMentionCoverageDto
  project: ProjectDto
  latestRun: LatestProjectRunDto
  health: HealthSnapshotDto | null
  topInsights: InsightDto[]
  /** Which query class `figures` cover: always `all`. Optional only so an older server's response still parses. */
  queryClassScope?: ProjectOverviewQueryClassScopeDto
  queryCounts: ProjectOverviewQueryCountsDto
  providers: ProjectOverviewProviderEntryDto[]
  transitions: ProjectOverviewTransitionsDto

  // Phase 2 additions — populated from the same snapshot data the existing
  // fields use. All additive; older clients that only read the legacy fields
  // continue to work.
  scores: ProjectOverviewScoresDto
  /** @deprecated Citation-only alias. Read `citationMovement` in new clients. */
  movementSummary: MovementSummaryDto
  /** Query-level citation gains and losses over queries shared by both sweeps. */
  citationMovement: MovementSummaryDto
  /** Query-level answer-mention gains and losses over queries shared by both sweeps. */
  mentionMovement: MovementSummaryDto
  /** Query-basket comparability and cohort changes for both movement fields. */
  movementComparison: MovementComparisonDto
  competitors: ProjectOverviewCompetitorDto[]
  /** What every page calls each competitor, by website: those tracked now, for the whole project or in one market, and those
   * only an older plan tracked. The name someone saved, else the one AI answers use, else the full address.
   * Optional only for older servers. */
  competitorNames?: { domain: string; label: string }[]
  providerScores: ProjectOverviewProviderScoreDto[]
  /** Insight echoes and server hints for the project page. Overview's "What changed" reads `whatChanged`. */
  attentionItems: AttentionItemDto[]
  /** Lost and gained mentions and citations in the latest check, one per query and direction, and runs in progress.
   * Optional only for older servers. */
  whatChanged?: ProjectOverviewWhatChangedDto
  runHistory: RunHistoryPointDto[]
  /** GSC queries that have impressions but aren't yet in the tracked basket.
   *  Rides on the overview DTO so the Opportunities tab and `canonry overview`
   *  render the same suggestions without a follow-up fetch. Empty when GSC
   *  isn't connected or there are no eligible candidates. */
  suggestedQueries: SuggestedQueriesSummaryDto
  dateRangeLabel: string
  contextLabel: string
}

const metricToneSchema = z.enum(['positive', 'caution', 'negative', 'neutral'])

const scoreSummarySchema = z.object({
  label: z.string(),
  value: z.string(),
  delta: z.string(),
  tone: metricToneSchema,
  description: z.string(),
  tooltip: z.string().optional(),
  trend: z.array(percent()),
  progress: percent().optional(),
  providerCoverage: z.string().optional(),
})

const mentionShareBreakdownSchema = z.object({
  projectMentionSnapshots: z.number().int().nonnegative(),
  competitorMentionSnapshots: z.number().int().nonnegative(),
  /** `projectMentionSnapshots + competitorMentionSnapshots`, the denominator of `score` and every `ranking` share. */
  combinedMentionSnapshots: z.number().int().nonnegative(),
  perCompetitor: z.array(z.object({
    domain: z.string(),
    mentionSnapshots: z.number().int().nonnegative(),
    shareOfCompetitiveTotal: percent(),
  })),
  /**
   * The project and every tracked competitor, zero-mention ones included,
   * most mentioned first (ties list the project first). Each share is the
   * row's mentions over `combinedMentionSnapshots`, so the shares sum to 1.
   * Empty when there is no head-to-head: no tracked competitors, or no brand
   * named in this class.
   */
  ranking: z.array(z.object({
    kind: z.enum(['project', 'competitor']),
    /** The tracked competitor's domain. Null on the project's row. */
    domain: z.string().nullable(),
    mentionSnapshots: z.number().int().nonnegative(),
    share: fraction(z.number().min(0).max(1)),
  })),
  snapshotsWithAnswerText: z.number().int().nonnegative(),
  snapshotsTotal: z.number().int().nonnegative(),
  score: percent(z.number().min(0).max(100)).nullable(),
})

const mentionShareSchema = scoreSummarySchema.extend({
  /** Non-brand queries — the competitive figure. See `MentionShareDto`. */
  breakdown: mentionShareBreakdownSchema,
  scope: z.enum(['non-brand', 'pooled']),
  /** Branded queries, beside the competitive figure and never inside it. */
  branded: mentionShareBreakdownSchema,
})

const movementSummarySchema = z.object({
  gained: z.number().int().nonnegative(),
  lost: z.number().int().nonnegative(),
  tone: metricToneSchema,
  hasPreviousRun: z.boolean(),
  gainedQueries: z.array(z.string()).optional(),
  lostQueries: z.array(z.string()).optional(),
})

const movementComparisonSchema = z.object({
  hasPreviousRun: z.boolean(),
  comparable: z.boolean(),
  querySetChanged: z.boolean(),
  previousRunAt: z.string().nullable(),
  currentQueryCount: z.number().int().nonnegative(),
  previousQueryCount: z.number().int().nonnegative(),
  comparableQueryCount: z.number().int().nonnegative(),
  addedQueryCount: z.number().int().nonnegative(),
  removedQueryCount: z.number().int().nonnegative(),
  addedQueries: z.array(z.string()),
  removedQueries: z.array(z.string()),
})

const projectOverviewInsightSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  runId: z.string().nullable(),
  type: z.enum([
    'regression',
    'gain',
    'opportunity',
    'first-citation',
    'provider-pickup',
    'persistent-gap',
    'competitor-gained',
    'competitor-lost',
    'gbp-lodging-gap',
    'gbp-listing-discrepancy',
    'gbp-cta-gap',
    'gbp-description-missing',
    'gbp-metric-drop',
    'gbp-keyword-drop',
  ]),
  severity: insightSeveritySchema,
  title: z.string(),
  query: z.string(),
  provider: z.string(),
  recommendation: z.object({
    action: z.string(),
    target: z.string().optional(),
    reason: z.string(),
  }).optional(),
  cause: z.object({
    cause: z.string(),
    competitorDomain: z.string().optional(),
    details: z.string().optional(),
  }).optional(),
  dismissed: z.boolean(),
  createdAt: z.string(),
})

const projectOverviewHealthSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  runId: z.string().nullable(),
  overallCitedRate: fraction().nullable(),
  overallMentionRate: fraction(),
  totalPairs: z.number().int().nonnegative(),
  citedPairs: z.number().int().nonnegative(),
  citationNotMeasuredPairs: z.number().int().nonnegative(),
  mentionedPairs: z.number().int().nonnegative(),
  providerBreakdown: z.record(z.string(), z.object({
    citedRate: fraction().nullable(),
    mentionRate: fraction(),
    cited: z.number().int().nonnegative(),
    mentioned: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    citationNotMeasured: z.number().int().nonnegative(),
  })),
  createdAt: z.string(),
  status: z.enum(['ready', 'no-data']),
  reason: z.literal('no-runs-yet').optional(),
})

const attentionItemSchema = z.object({
  id: z.string(),
  tone: metricToneSchema,
  title: z.string(),
  detail: z.string(),
  actionLabel: z.string(),
  href: z.string(),
})

/** The most queries each What changed list names. `queryCount` is always the full count. */
export const OVERVIEW_WHAT_CHANGED_QUERY_LIMIT = 25

/** Why the latest check has no comparison, so nothing in it can count as lost or gained. */
export const OVERVIEW_WHAT_CHANGED_UNAVAILABLE_REASONS = [
  /** No completed check yet. */
  'not-measured',
  /** Nothing earlier to compare with: the first check, or an earlier one outside `since`. */
  'no-previous-check',
  /** Advanced: the previous sweep measured another plan definition. */
  'definition-changed',
  /** Advanced: the previous sweep asked other engines or models. */
  'model-changed',
  /** Advanced: either sweep is partial. */
  'partial-run',
  /** Advanced: the active plan is schema v1, which freezes no Property definition to compare. */
  'legacy-plan',
  /** Advanced: the previous sweep could not be read. */
  'unreadable',
] as const

/** One query that lost or gained a signal in the latest check, and where. */
export const overviewWhatChangedQuerySchema = z.object({
  /** The tracked query's id (Simple) or the plan's query id (Advanced). */
  queryId: z.string().nullable(),
  query: z.string(),
  /** The server's class for the query; null when it has no single class. */
  queryClass: queryClassSchema.nullable(),
  /** Answer engines whose answer lost (or gained) the signal. */
  providers: z.array(z.string()),
  /** Locations of those answers; null is an answer measured without a location. */
  locations: z.array(z.string().nullable()),
  /** Advanced: the Properties that lost (or gained) the signal on this query. Always empty for Simple. */
  properties: z.array(z.object({ key: z.string(), label: z.string() })),
  /** Advanced: the frozen markets of those answers. Always empty for Simple. */
  markets: z.array(z.object({ key: z.string(), label: z.string() })),
})
export type OverviewWhatChangedQueryDto = z.output<typeof overviewWhatChangedQuerySchema>

/** One signal's losses or gains. Mentions and citations are counted apart; neither is read from the other. */
export const overviewWhatChangedSignalSchema = z.object({
  /** Distinct queries that lost (or gained) the signal in at least one answer of the latest check. */
  queryCount: z.number().int().nonnegative(),
  /** At most `OVERVIEW_WHAT_CHANGED_QUERY_LIMIT` of those queries, in query text order. */
  queries: z.array(overviewWhatChangedQuerySchema),
  /** True when `queries` names fewer queries than `queryCount`. */
  truncated: z.boolean(),
})
export type OverviewWhatChangedSignalDto = z.output<typeof overviewWhatChangedSignalSchema>

export const overviewWhatChangedComparisonSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('available'),
    /** The earlier runs the latest check was compared with, newest first. */
    previousRunIds: z.array(z.string()).min(1),
  }),
  z.object({
    state: z.literal('unavailable'),
    reason: z.enum(OVERVIEW_WHAT_CHANGED_UNAVAILABLE_REASONS),
  }),
])
export type OverviewWhatChangedComparisonDto = z.output<typeof overviewWhatChangedComparisonSchema>

/**
 * Overview's "What changed": the latest check's lost and gained mentions and
 * citations, one per query, and the AI Visibility runs in progress. A query can
 * lose a signal on one answer and gain it on another, so it can count in both
 * directions. Simple compares each engine's answer with that engine's previous
 * check of the same query, asked from the same location. Advanced compares
 * each Property's answer with the comparable previous sweep, as the visibility
 * report's change does.
 */
export const projectOverviewWhatChangedSchema = z.object({
  mode: z.enum(['simple', 'advanced']),
  /** The completed check the changes read; null before the first one. */
  latestCheck: z.object({
    runIds: z.array(z.string()).min(1),
    createdAt: z.string(),
  }).nullable(),
  comparison: overviewWhatChangedComparisonSchema,
  lostMentions: overviewWhatChangedSignalSchema,
  lostCitations: overviewWhatChangedSignalSchema,
  /** Queries with an answer not mentioned in the previous check and mentioned now. Absent from servers before 7.123.0. */
  gainedMentions: overviewWhatChangedSignalSchema.optional(),
  /** Queries with an answer not cited in the previous check and cited now. Absent from servers before 7.123.0. */
  gainedCitations: overviewWhatChangedSignalSchema.optional(),
  /** Queued and running AI Visibility runs, probes left out. */
  activeRuns: z.object({
    count: z.number().int().nonnegative(),
    runIds: z.array(z.string()),
  }),
  /** The rows Overview lists for this project, in order. Empty when nothing changed. */
  items: z.array(attentionItemSchema),
})
export type ProjectOverviewWhatChangedDto = z.output<typeof projectOverviewWhatChangedSchema>

/** Runtime and OpenAPI schema for the agent-first composite overview. */
export const projectOverviewDtoSchema = z.object({
  nextVisibilityCheckAt: z.string().datetime().nullable().optional(),
  sentiment: sentimentOverviewSchema.optional(),
  mentionCoverage: projectOverviewMentionCoverageSchema.optional(),
  project: projectDtoSchema,
  latestRun: latestProjectRunDtoSchema,
  health: projectOverviewHealthSchema.nullable(),
  topInsights: z.array(projectOverviewInsightSchema),
  queryClassScope: z.object({
    queryClass: z.literal('all'),
    figures: z.array(z.string()),
    note: z.string(),
  }).optional(),
  queryCounts: z.object({
    totalQueries: z.number().int().nonnegative(),
    citedQueries: z.number().int().nonnegative(),
    notCitedQueries: z.number().int().nonnegative(),
    citedRate: fraction().nullable(),
    citationNotMeasuredQueries: z.number().int().nonnegative(),
    mentionedQueries: z.number().int().nonnegative(),
    notMentionedQueries: z.number().int().nonnegative(),
    mentionRate: fraction(),
  }),
  providers: z.array(z.object({
    provider: z.string(),
    citedRate: fraction().nullable(),
    cited: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    citationNotMeasured: z.number().int().nonnegative(),
  })),
  transitions: z.object({
    since: z.string().nullable(),
    gained: z.number().int().nonnegative(),
    lost: z.number().int().nonnegative(),
    emerging: z.number().int().nonnegative(),
  }),
  scores: z.object({
    mention: scoreSummarySchema,
    visibility: scoreSummarySchema,
    mentionShare: mentionShareSchema,
    gapQueries: scoreSummarySchema,
    mentionGaps: scoreSummarySchema,
    indexCoverage: scoreSummarySchema,
    competitorPressure: scoreSummarySchema,
    runStatus: scoreSummarySchema,
  }),
  movementSummary: movementSummarySchema,
  citationMovement: movementSummarySchema,
  mentionMovement: movementSummarySchema,
  movementComparison: movementComparisonSchema,
  competitors: z.array(z.object({
    id: z.string(),
    domain: z.string(),
    aliases: z.array(z.string()).optional(),
    autoAliasNames: z.array(z.string()).optional(),
    citationCount: z.number().int().nonnegative(),
    totalQueries: z.number().int().nonnegative(),
    pressureLabel: z.enum(['None', 'Low', 'Moderate', 'High']),
    citedQueries: z.array(z.string()),
  })),
  competitorNames: z.array(z.object({ domain: z.string(), label: z.string() })).optional(),
  providerScores: z.array(z.object({
    provider: z.string(),
    model: z.string().nullable(),
    score: percent().nullable(),
    cited: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    citationNotMeasured: z.number().int().nonnegative(),
    trend: z.array(percent()).optional(),
  })),
  attentionItems: z.array(attentionItemSchema),
  whatChanged: projectOverviewWhatChangedSchema.optional(),
  runHistory: z.array(z.object({
    runId: z.string(),
    createdAt: z.string(),
    citedCount: z.number().int().nonnegative(),
    totalCount: z.number().int().nonnegative(),
    citationNotMeasuredCount: z.number().int().nonnegative(),
    citationRate: percent().nullable(),
    mentionedCount: z.number().int().nonnegative(),
    mentionRate: percent(),
    status: z.string(),
  })),
  suggestedQueries: z.object({
    rows: z.array(z.object({
      query: z.string(),
      impressions: z.number(),
      clicks: z.number(),
      avgPosition: z.number(),
      reason: z.string(),
    })),
    totalCandidates: z.number().int().nonnegative(),
    skippedAlreadyTracked: z.number().int().nonnegative(),
  }),
  dateRangeLabel: z.string(),
  contextLabel: z.string(),
}) satisfies z.ZodType<ProjectOverviewDto>

/** Stored portfolio rows and changes, without project-detail evidence and history. */
export const projectOverviewSummaryDtoSchema = z.object({
  project: projectDtoSchema,
  mentionCoverage: projectOverviewMentionCoverageSchema,
  queryClassScope: projectOverviewDtoSchema.shape.queryClassScope.unwrap(),
  sentiment: sentimentOverviewSchema.optional(),
  whatChanged: projectOverviewWhatChangedSchema,
  competitorPressure: scoreSummarySchema,
  competitorCount: z.number().int().nonnegative(),
  providerCoverage: z.string().optional(),
  visibilitySummary: scoreSummarySchema.pick({ label: true, value: true, tone: true }),
  queryCounts: projectOverviewDtoSchema.shape.queryCounts.pick({
    totalQueries: true, citedQueries: true, citationNotMeasuredQueries: true,
  }),
})
export type ProjectOverviewSummaryDto = z.output<typeof projectOverviewSummaryDtoSchema>

// Keep the project in position when only its overview failed.
export const projectOverviewsSchema = z.array(z.union([
  projectOverviewDtoSchema,
  z.object({ project: projectDtoSchema, error: z.object({ code: z.string(), message: z.string() }) }),
]))
export type ProjectOverviews = z.infer<typeof projectOverviewsSchema>

export const searchHitKindSchema = z.enum(['snapshot', 'insight', 'research', 'social', 'review'])
export const SearchHitKinds = searchHitKindSchema.enum
export type SearchHitKind = z.infer<typeof searchHitKindSchema>
/** Default kinds returned when `?kinds=` is omitted so older clients only receive legacy hit kinds. */
export const DEFAULT_SEARCH_HIT_KINDS: readonly SearchHitKind[] = [SearchHitKinds.snapshot, SearchHitKinds.insight]
/** All indexed project search kinds; opted into explicitly by new clients or `?kinds=all`. */
export const ALL_SEARCH_HIT_KINDS: readonly SearchHitKind[] = searchHitKindSchema.options

export const projectSearchSnapshotHitSchema = z.object({
  kind: z.literal('snapshot'),
  id: z.string(),
  runId: z.string(),
  query: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  citationState: projectSearchTargetCitationStateSchema,
  /** Per-Property attribution from the snapshot's frozen measurement plan revision, when plan-pinned. */
  measurement: projectSearchSnapshotMeasurementSchema.optional(),
  /**
   * True when the answer came from a probe run. No tracked figure counts a
   * probe, so leave these hits out before counting answers. Absent on an
   * answer from a sweep.
   */
  probe: z.literal(true).optional(),
  matchedField: z.enum(['answerText', 'citedDomains', 'citedUrls', 'searchQueries', 'query']),
  snippet: z.string(),
  createdAt: z.string(),
})

export type ProjectSearchSnapshotHitDto = z.infer<typeof projectSearchSnapshotHitSchema>

export const projectSearchInsightHitSchema = z.object({
  kind: z.literal('insight'),
  id: z.string(),
  runId: z.string().nullable(),
  type: z.enum([
    'regression',
    'gain',
    'opportunity',
    'first-citation',
    'provider-pickup',
    'persistent-gap',
    'competitor-gained',
    'competitor-lost',
    // Google Business Profile (local-AEO) insight types — see InsightType.
    'gbp-lodging-gap',
    'gbp-listing-discrepancy',
    'gbp-cta-gap',
    'gbp-description-missing',
    'gbp-metric-drop',
    'gbp-keyword-drop',
  ]),
  severity: insightSeveritySchema,
  title: z.string(),
  query: z.string(),
  provider: z.string(),
  matchedField: z.enum(['title', 'query', 'recommendation', 'cause']),
  snippet: z.string(),
  dismissed: z.boolean(),
  createdAt: z.string(),
})

export type ProjectSearchInsightHitDto = z.infer<typeof projectSearchInsightHitSchema>

export const projectSearchResearchHitSchema = z.object({
  kind: z.literal('research'),
  id: z.string(),
  researchRunId: z.string(),
  query: z.string(),
  provider: z.string(),
  model: z.string(),
  citationState: citationStateSchema.nullable(),
  matchedField: z.enum(['answerText', 'citedDomains', 'searchQueries', 'query']),
  snippet: z.string(),
  createdAt: z.string(),
})

export type ProjectSearchResearchHitDto = z.infer<typeof projectSearchResearchHitSchema>

export const projectSearchSocialHitSchema = z.object({
  kind: z.literal('social'),
  id: z.string(),
  runId: z.string(),
  platform: socialMonitorPlatformSchema,
  externalUrl: z.string(),
  authorHandle: z.string().nullable(),
  title: z.string().nullable(),
  community: z.string().nullable(),
  matchedField: z.enum(['title', 'contentText', 'matchedQuery', 'linkedUrls', 'community', 'author']),
  snippet: z.string(),
  postedAt: z.string(),
  createdAt: z.string(),
})

export type ProjectSearchSocialHitDto = z.infer<typeof projectSearchSocialHitSchema>

export const projectSearchReviewHitSchema = z.object({
  kind: z.literal('review'),
  id: z.string(),
  locationName: z.string(),
  origin: gbpReviewOriginSchema,
  starRating: z.number().int().min(1).max(5).nullable(),
  reviewerName: z.string().nullable(),
  matchedField: z.enum(['comment', 'reply', 'reviewer']),
  snippet: z.string(),
  createdAt: z.string(),
})

export type ProjectSearchReviewHitDto = z.infer<typeof projectSearchReviewHitSchema>

export const projectSearchHitSchema = z.discriminatedUnion('kind', [
  projectSearchSnapshotHitSchema,
  projectSearchInsightHitSchema,
  projectSearchResearchHitSchema,
  projectSearchSocialHitSchema,
  projectSearchReviewHitSchema,
])

export type ProjectSearchHitDto = z.infer<typeof projectSearchHitSchema>

export const projectSearchResponseSchema = z.object({
  query: z.string(),
  totalHits: z.number().int().nonnegative(),
  truncated: z.boolean(),
  hits: z.array(projectSearchHitSchema),
})

export type ProjectSearchResponseDto = z.infer<typeof projectSearchResponseSchema>
