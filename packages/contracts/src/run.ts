import { z } from 'zod'
import { projectSearchSnapshotMeasurementSchema, projectSearchTargetAttributionSchema } from './snapshot-attribution.js'
import { locationContextSchema, providerNameSchema } from './provider.js'
import { citedUrlCaptureStatusSchema } from './cited-urls.js'
import { measurementExecutionIdentitySchema, measurementRunScopeRequestSchema, measurementRunScopeSchema } from './measurement-run.js'
import { retrievalContractSchema, retrievalStatusSchema } from './retrieval.js'
import { answerEvidenceSchema } from './answer-evidence.js'
import { mentionIdentitySchema } from './mention-identity.js'
import { classifyProviderErrorMessage, providerErrorCodeSchema } from './provider-errors.js'
import { pricingTierSchema, providerBatchStatusSchema, providerDispatchModeSchema, snapshotUsageSchema } from './provider-batch.js'
import { runSyncSummarySchema } from './run-sync-summary.js'
import { visibilityReportPopulationClassSchema } from './visibility-report.js'

export const runStatusSchema = z.enum(['queued', 'running', 'completed', 'partial', 'failed', 'cancelled'])
export type RunStatus = z.infer<typeof runStatusSchema>
export const RunStatuses = runStatusSchema.enum

export const runKindSchema = z.enum([
  'answer-visibility',
  'site-audit',
  'gsc-sync',
  'inspect-sitemap',
  'ga-sync',
  'bing-inspect',
  'bing-inspect-sitemap',
  'bing-sync',
  'backlink-extract',
  'traffic-sync',
  'aeo-discover-seed',
  'aeo-discover-probe',
  'gbp-sync',
  'ads-sync',
  'google-ads-sync',
  'gtm-sync',
  'seo-sync',
  'social-monitor',
  'web-analytics-sync',
  'social-stats-sync',
])
export type RunKind = z.infer<typeof runKindSchema>
export const RunKinds = runKindSchema.enum

/**
 * Optional filters shared by `GET /runs` and `GET /projects/:name/runs`.
 * Both validate against the run enums so an unknown value is a 400 instead
 * of a silently empty list, and the MCP `canonry_runs_list` input reuses this
 * shape so every surface accepts the same filters.
 */
export const runListFilterQuerySchema = z.object({
  kind: runKindSchema.optional(),
  excludeKind: runKindSchema.optional(),
  excludeKinds: z.preprocess(value => {
    const items: readonly unknown[] | null = typeof value === 'string' ? [value] : Array.isArray(value) ? value : null
    return items ? [...new Set(items.flatMap((item): unknown[] => typeof item === 'string' ? item.split(',').map(part => part.trim()) : [item]))] : value
  }, z.array(runKindSchema).max(runKindSchema.options.length)).optional(),
  status: runStatusSchema.optional(),
})
export type RunListFilterQuery = z.infer<typeof runListFilterQuerySchema>

/**
 * What caused this run to be created.
 *
 * - `manual`        operator-initiated full sweep (CLI `canonry run` or the
 *                   dashboard "Run now" button) — feeds dashboard + analytics
 * - `scheduled`     fired by the cron scheduler — feeds dashboard + analytics
 * - `config-apply`  triggered by `canonry apply` after a queries/competitors
 *                   change — feeds dashboard + analytics
 * - `backfill`      historical recomputation (CLI `canonry backfill`) — does
 *                   not displace the latest "live" run on the dashboard
 * - `probe`         operator/agent test run that exercises a query × provider
 *                   slice to verify behavior (e.g. "did the OpenAI provider
 *                   migration still work?"). Probes do NOT feed dashboard,
 *                   analytics, intelligence, or notifications. They remain
 *                   queryable for audit but never displace a real sweep.
 */
export const runTriggerSchema = z.enum(['manual', 'scheduled', 'config-apply', 'backfill', 'probe'])
export type RunTrigger = z.infer<typeof runTriggerSchema>
export const RunTriggers = runTriggerSchema.enum

/**
 * Whether the project's domain is among an answer's source links.
 *
 * - `cited`         a source link belongs to the project
 * - `not-cited`     the answer's sources were checked and none belongs to the project
 * - `not-measured`  the engine returned no sources tied to the answer (a local
 *                   model has no web access), so a citation was never observed.
 *                   It is not a miss: it leaves every cited numerator and
 *                   denominator. Read stored rows through `readCitationState`,
 *                   which also reads older rows of such engines this way.
 */
export const citationStateSchema = z.enum(['cited', 'not-cited', 'not-measured'])
export type CitationState = z.infer<typeof citationStateSchema>
export const CitationStates = citationStateSchema.enum

export const visibilityStateSchema = z.enum(['visible', 'not-visible'])
export type VisibilityState = z.infer<typeof visibilityStateSchema>
export const VisibilityStates = visibilityStateSchema.enum

/**
 * Canonical vocabulary for answer-text presence. Use this in new APIs, CLI
 * flags, and UI labels. `visibilityState` is the legacy name for the same
 * signal — kept on DTOs for backwards compatibility but new consumers should
 * read `mentionState` instead.
 */
export const mentionStateSchema = z.enum(['mentioned', 'not-mentioned'])
export type MentionState = z.infer<typeof mentionStateSchema>
export const MentionStates = mentionStateSchema.enum

/**
 * Per-run citation transition, computed at read time. `cited` and `not-cited`
 * are the steady states, `emerging` and `lost` move between them, and `new` is
 * the first measured observation. `not-measured` marks an answer whose engine
 * returns no sources: it is never a transition, and the next measured answer
 * is compared with the last measured one, so a gap in measurement can neither
 * gain nor lose a citation.
 */
export const computedTransitionSchema = z.enum(['new', 'cited', 'lost', 'emerging', 'not-cited', 'not-measured'])
export type ComputedTransition = z.infer<typeof computedTransitionSchema>
export const ComputedTransitions = computedTransitionSchema.enum

/**
 * Per-run mention transition values for the timeline endpoint. Parallel to
 * `ComputedTransition` (which describes citation transitions). `'mentioned'`
 * and `'not-mentioned'` are the steady-state values; `'emerging'` and
 * `'lost'` are the cross-run transitions; `'new'` is the first observation.
 */
export const mentionTransitionSchema = z.enum(['new', 'mentioned', 'lost', 'emerging', 'not-mentioned'])
export type MentionTransition = z.infer<typeof mentionTransitionSchema>
export const MentionTransitions = mentionTransitionSchema.enum

/**
 * Operator-supplied triggers on POST /runs. The other RunTrigger values
 * (`scheduled`, `config-apply`, `backfill`) are set server-side based on
 * the call site and aren't accepted from external callers.
 */
const operatorTriggerSchema = z.enum([RunTriggers.manual, RunTriggers.probe])

const runPreviewTokenSchema = z.string().regex(/^[0-9a-f]{64}$/)

export const runTriggerRequestSchema = z.object({
  /** Admission precondition for the unfiltered manual launch described by run-preview. */
  previewToken: runPreviewTokenSchema.optional(),
  kind: z.literal(RunKinds['answer-visibility']).optional(),
  trigger: operatorTriggerSchema.optional(),
  // Only omission selects the configured roster. An empty selection must
  // never expand a paid sweep to every provider.
  providers: z.array(providerNameSchema.trim().min(1)).min(1).optional(),
  queries: z.array(z.string().min(1)).min(1).optional(),
  /**
   * Spot-check a slice of the project's published measurement plan. Groups
   * expand to their member targets; the run measures only the questions those
   * targets selected. Omit for a full sweep.
   */
  measurementScope: measurementRunScopeRequestSchema.optional(),
  location: z.string().min(1).optional(),
  allLocations: z.boolean().optional(),
  noLocation: z.boolean().optional(),
  /**
   * How to dispatch this run's providers. Omitted or `sync` calls each
   * provider once per slot, as always. `batch` sends every provider that can
   * (a full plan sweep, a batch-capable adapter enabled in config.yaml, every
   * slot's model frozen) to its asynchronous batch API; the rest run sync. A
   * batch request that no provider can honour is refused rather than silently
   * run sync.
   */
  dispatchMode: providerDispatchModeSchema.optional(),
  /**
   * Queue the run even though it would be refused with `PROVIDERS_FAILING`
   * (see `PROVIDER_ACCOUNT_FAILURE_STREAK`). Admission only: it changes
   * nothing about what the run measures, and is not stored.
   */
  force: z.boolean().optional(),
}).refine(
  (data) => Number(Boolean(data.location)) + Number(Boolean(data.allLocations)) + Number(Boolean(data.noLocation)) <= 1,
  { message: 'Only one of "location", "allLocations", or "noLocation" may be provided' },
).refine(
  data => !data.previewToken || !(data.trigger === RunTriggers.probe || data.providers || data.queries || data.measurementScope
    || data.location || data.allLocations || data.noLocation || data.dispatchMode || data.force),
  { message: 'A reviewed check must use the default manual run settings.', path: ['previewToken'] },
)

export type RunTriggerRequest = z.infer<typeof runTriggerRequestSchema>

/**
 * Run admission refuses a new answer-visibility run (`PROVIDERS_FAILING`) when
 * every provider it would call failed on its account (a rejected key, denied
 * access, or no credit) in each of its last this-many runs.
 */
export const PROVIDER_ACCOUNT_FAILURE_STREAK = 10
/** How long after the newest such failure one run is let through again. */
export const PROVIDER_ACCOUNT_RETRY_HOURS = 24

/**
 * A provider held back because it keeps failing on its account: it failed
 * with `PROVIDER_AUTH` or `PROVIDER_BILLING` in each of its last
 * `PROVIDER_ACCOUNT_FAILURE_STREAK` runs that called it, the newest of those
 * finished less than `PROVIDER_ACCOUNT_RETRY_HOURS` ago, and no settings save
 * that could fix it came after the oldest. A run skips it; a run whose
 * providers are all held is refused with `PROVIDERS_FAILING`.
 */
export const providerAccountStreakSchema = z.object({
  /** How its newest failure was classified: `PROVIDER_AUTH` or `PROVIDER_BILLING`. */
  code: providerErrorCodeSchema,
  /** Runs in a row it failed this way (the threshold). */
  consecutiveRuns: z.number().int().positive(),
  /** When the oldest run of the streak was created. */
  since: z.string(),
  /** The newest run it failed in. */
  latestRunId: z.string(),
  /** When it is next called without `force`: the retry interval after its newest failure finished. */
  retryAfter: z.string(),
})
export type ProviderAccountStreak = z.infer<typeof providerAccountStreakSchema>

export const runProviderErrorSchema = z.object({
  /** Human-readable error message (best-effort extracted from `raw.error.message` / `raw.message`, otherwise the raw text with any `[provider-X]` prefix stripped). */
  message: z.string(),
  /** Original provider response payload, if the underlying error body parsed as JSON. Use this for structured fields like HTTP status, error code, etc. */
  raw: z.unknown().optional(),
  /**
   * What kind of failure this was, classified from the provider's full error
   * text when it happened. Absent on errors stored before per-provider codes
   * existed and on entries that are not a provider's own failure.
   */
  code: providerErrorCodeSchema.optional(),
  /**
   * True when the run did not call this provider because it keeps failing on
   * its account (the run's `skippedProviders`). `code` is that failure. A
   * skipped provider neither extends nor ends its failure streak.
   */
  skipped: z.boolean().optional(),
})

export type RunProviderErrorDto = z.infer<typeof runProviderErrorSchema>

export const runErrorSchema = z.object({
  /** Top-level message for runs that failed without a per-provider error (e.g. user cancellation, internal scheduling failures). */
  message: z.string().optional(),
  /** Per-provider errors for visibility-sweep runs that had at least one provider fail. */
  providers: z.record(z.string(), runProviderErrorSchema).optional(),
})

export type RunErrorDto = z.infer<typeof runErrorSchema>

/**
 * The providers a run sends to a provider batch API, frozen at queue time.
 * Only `batch` entries appear; a provider that is not listed runs sync.
 */
export const runDispatchModesSchema = z.record(z.string(), z.literal(providerDispatchModeSchema.enum.batch))
export type RunDispatchModes = z.infer<typeof runDispatchModesSchema>

/**
 * One provider batch of a run, as the run detail reports it. While any batch
 * is `submitted` or `ended` the run stays `running`: it is waiting on the
 * provider, not hung.
 */
export const providerBatchSummaryDtoSchema = z.object({
  id: z.string(),
  provider: z.string(),
  model: z.string(),
  status: providerBatchStatusSchema,
  /** Lines submitted in this batch. */
  requestCount: z.number().int().nonnegative(),
  /** Result lines mapped back to their slot so far. */
  ingestedCount: z.number().int().nonnegative(),
  /** Of those, the answers stored as snapshots. */
  recordedCount: z.number().int().nonnegative(),
  submittedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  /** When canonry cancels the batch if the provider has not finished it. */
  deadlineAt: z.string(),
  error: z.string().nullable(),
})
export type ProviderBatchSummaryDto = z.infer<typeof providerBatchSummaryDtoSchema>

/**
 * Billable usage of one run, per provider and price tier, summed server-side
 * from the stored answers. Answers that predate usage capture are counted
 * nowhere. `estimatedCostMicros` sums the priced answers only (integer
 * micro-USD) and is null when none of them is priced; `unpricedAnswers`
 * counts the answers whose model has no known price.
 */
export const runUsageSummaryRowSchema = z.object({
  provider: z.string(),
  pricingTier: pricingTierSchema,
  answers: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  searchCount: z.number().int().nonnegative(),
  estimatedCostMicros: z.number().int().nonnegative().nullable(),
  unpricedAnswers: z.number().int().nonnegative(),
})
export type RunUsageSummaryRow = z.infer<typeof runUsageSummaryRowSchema>

export const runDtoSchema = z.object({
  sourceId: z.string().nullable().optional(),
  id: z.string(),
  projectId: z.string(),
  kind: runKindSchema,
  status: runStatusSchema,
  trigger: runTriggerSchema.default('manual'),
  measurementPlanVersionId: z.string().nullable().optional(),
  measurementManifest: z.record(z.string(), z.unknown()).nullable().optional(),
  /**
   * Set only on a spot check: the groups/targets that were asked for and the
   * targets they resolved to. Null on a run that measured the whole plan.
   */
  measurementScope: measurementRunScopeSchema.nullable().optional(),
  /**
   * What this run measured with. One plan revision measured under one
   * execution identity is a comparable series; a change of engine or model
   * starts a new one, which a chart should break and annotate at.
   */
  measurementExecutionIdentity: measurementExecutionIdentitySchema.nullable().optional(),
  location: z.string().nullable().optional(),
  queries: z.array(z.string()).nullable().optional(),
  startedAt: z.string().nullable().optional(),
  finishedAt: z.string().nullable().optional(),
  error: runErrorSchema.nullable().optional(),
  /**
   * Which version of the project's query set this run measured. Null on runs
   * that predate basket versioning and on runs scoped to a subset of queries,
   * neither of which measured a whole recorded set.
   */
  queryBasketRevision: z.number().int().nullable().optional(),
  /**
   * Providers this run dispatches to a provider batch API, frozen at queue
   * time (`{}` when every provider runs sync). Present on every run that
   * measured a published plan; planless runs, which never batch, omit it.
   */
  dispatchModes: runDispatchModesSchema.optional(),
  /**
   * Providers this run does not call because each keeps failing on its
   * account, decided when it was queued. A probe or a `force` run skips none.
   * Each has an `error.providers` entry with `skipped: true` once the run
   * finishes. Omitted when the run skips none.
   */
  skippedProviders: z.record(z.string(), providerAccountStreakSchema).optional(),
  /**
   * What a sync run did and why it stopped, for syncs that record one (a
   * Cloudflare Queue traffic sync, a completed Search Console sync). Omitted
   * on every other run.
   */
  syncSummary: runSyncSummarySchema.optional(),
  /**
   * Number of stored answer snapshots for an `answer-visibility` run. Omitted
   * on other run kinds and by older servers.
   */
  answerCount: z.number().int().nonnegative().optional(),
  /**
   * Answers an answer-visibility sweep set out to collect, recorded when it
   * started: every query it asks times every engine it calls (a published
   * plan's slots for those engines), leaving out engines it skips or cannot
   * reach. Omitted before the sweep starts, on runs from before it was
   * recorded, on other run kinds, and by older servers.
   */
  plannedAnswers: z.number().int().nonnegative().optional(),
  /**
   * Stored answer snapshot counts keyed by provider name for an
   * `answer-visibility` run. Omitted on other run kinds and by older servers.
   */
  answersByProvider: z.record(z.string(), z.number().int().nonnegative()).optional(),
  createdAt: z.string(),
})

export type RunDto = z.infer<typeof runDtoSchema>

/** One bulk request always uses the configured default location per project. */
export const triggerAllRunsRequestSchema = z.object({
  kind: runTriggerRequestSchema.shape.kind,
  providers: runTriggerRequestSchema.shape.providers,
  dispatchMode: runTriggerRequestSchema.shape.dispatchMode,
  force: runTriggerRequestSchema.shape.force,
})
export type TriggerAllRunsRequest = z.infer<typeof triggerAllRunsRequestSchema>

/** HTTP 207 includes refusals alongside queued runs. Never retry a whole partially accepted batch. */
export const triggerAllRunsResponseSchema = z.array(z.union([
  runDtoSchema.extend({ projectName: z.string() }),
  z.object({
    projectId: z.string(),
    projectName: z.string(),
    status: z.enum(['conflict', 'error']),
    error: z.string(),
    errorCode: z.string().optional(),
  }),
]))
export type TriggerAllRunsResponse = z.infer<typeof triggerAllRunsResponseSchema>

/**
 * Whether the project's next full answer-visibility sweep would be admitted,
 * for a selected provider list. Scheduled sweeps use the schedule's providers
 * when it names some, while manual sweeps use the project's providers. Both
 * use a published plan's frozen providers. A probe or a `force` run is never held back.
 */
export const runAdmissionDtoSchema = z.object({
  /** Every provider the sweep would call is held back, so it is refused (`PROVIDERS_FAILING`); a scheduled one skips its slot. */
  refused: z.boolean(),
  /** When a refused sweep is next let through without `force`: the earliest provider `retryAfter`. Null when not refused. */
  retryAfter: z.string().nullable(),
  /** Each provider the sweep would call that is held back. Empty when none is. */
  providers: z.record(z.string(), providerAccountStreakSchema),
})
export type RunAdmissionDto = z.infer<typeof runAdmissionDtoSchema>

/**
 * Why the next full manual sweep cannot start: an edited Advanced draft is not
 * published, nothing is tracked, no engine it would call can run, every engine
 * it would call keeps failing on its account, or a sweep is already active.
 */
export const runPreviewBlockedReasonSchema = z.enum(['unpublished-plan', 'no-queries', 'no-provider', 'providers-failing', 'run-in-progress'])
export type RunPreviewBlockedReason = z.infer<typeof runPreviewBlockedReasonSchema>
export const RunPreviewBlockedReasons = runPreviewBlockedReasonSchema.enum

const runPreviewQuerySchema = z.object({ id: z.string(), query: z.string() }).strict()

/** Stored-only projection of the next unfiltered manual sweep; it reserves no work. */
export const runPreviewDtoSchema = z.object({
  /** Send this back to require the same workload at admission. Absent on blocked checks and older servers. */
  previewToken: runPreviewTokenSchema.optional(),
  mode: z.enum(['simple', 'advanced']),
  revision: z.number().int().positive().nullable(),
  queryCount: z.number().int().nonnegative(),
  /** Unique query identities and text, frozen at the published revision in Advanced. */
  plannedQueries: z.array(runPreviewQuerySchema).optional(),
  /** Saved queries outside that revision. Absent on older servers. */
  unassignedQueries: z.array(runPreviewQuerySchema).optional(),
  assignmentCount: z.number().int().nonnegative().nullable(),
  queryClasses: z.array(z.object({
    queryClass: visibilityReportPopulationClassSchema,
    queryCount: z.number().int().nonnegative(),
    assignmentCount: z.number().int().nonnegative().nullable(),
  }).strict()),
  /** Provider requests currently runnable, after unavailable engines and account holds. */
  requestCount: z.number().int().nonnegative(),
  /** Planned answer slots, including engines that cannot currently be called. */
  expectedRequestCount: z.number().int().nonnegative(),
  engines: z.array(z.object({
    provider: z.string(),
    models: z.array(z.string()),
    requestCount: z.number().int().nonnegative(),
    expectedRequestCount: z.number().int().nonnegative(),
    available: z.boolean(),
  }).strict()),
  locations: z.array(z.object({ location: z.string().nullable(), requestCount: z.number().int().nonnegative() }).strict()),
  admission: runAdmissionDtoSchema,
  activeRunId: z.string().nullable(),
  /** Workload and admission readiness; this does not grant the caller write authority. */
  canStart: z.boolean(),
  blockedReason: runPreviewBlockedReasonSchema.nullable(),
}).strict()
export type RunPreviewDto = z.infer<typeof runPreviewDtoSchema>

const PROVIDER_PREFIX = /^\[provider-[\w-]+\]\s+/

/** Parse one provider's error message into a structured form. Strips any `[provider-X] ` prefix and attempts to parse the body as JSON. */
export function parseProviderErrorMessage(msg: string): RunProviderErrorDto {
  const stripped = msg.replace(PROVIDER_PREFIX, '')
  try {
    const raw: unknown = JSON.parse(stripped)
    if (raw && typeof raw === 'object') {
      const inner = raw as { error?: { message?: unknown }; message?: unknown }
      const fromErrorMessage = typeof inner.error?.message === 'string' ? inner.error.message : undefined
      const fromMessage = typeof inner.message === 'string' ? inner.message : undefined
      return { message: fromErrorMessage ?? fromMessage ?? stripped, raw }
    }
  } catch {
    // not JSON — fall through to plain message
  }
  return { message: stripped }
}

/**
 * Parse the `runs.error` DB column into the structured `RunErrorDto`.
 * Handles four shapes for back-compat:
 *   1. New per-provider:    `{"providers":{"gemini":{"message":"...","raw":{...}}}}`
 *   2. New top-level:       `{"message":"Cancelled by user"}`
 *   3. Legacy double-string: `{"gemini":"[provider-gemini] {...}"}`
 *   4. Plain string:         `Cancelled by user` (pre-structured cancellations)
 */
export function parseRunError(raw: string | null | undefined): RunErrorDto | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { message: raw }
  }
  if (!parsed || typeof parsed !== 'object') {
    return { message: raw }
  }
  const obj = parsed as Record<string, unknown>
  const hasProviders = obj.providers && typeof obj.providers === 'object'
  const hasMessage = typeof obj.message === 'string'
  if (hasProviders || hasMessage) {
    return parsed as RunErrorDto
  }
  // Legacy: { providerName: "[provider-X] msg..." }
  const providers = Object.create(null) as Record<string, RunProviderErrorDto>
  for (const [name, val] of Object.entries(obj)) {
    providers[name] = parseProviderErrorMessage(typeof val === 'string' ? val : JSON.stringify(val))
  }
  return { providers }
}

/** Build a `RunErrorDto` from a map of provider → raw error message (the writer-side shape used in the job runner). */
export function buildRunErrorFromMessages(messages: Iterable<readonly [string, string]>): RunErrorDto {
  const providers = Object.create(null) as Record<string, RunProviderErrorDto>
  for (const [name, msg] of messages) {
    providers[name] = parseProviderErrorMessage(msg)
  }
  return { providers }
}

/**
 * `buildRunErrorFromMessages` for answer-provider failures: each entry also
 * carries its `code`, classified from the raw message. The stored `message`
 * keeps only the readable part of a JSON body, which drops the very markers
 * that tell a Gemini rate limit (`RESOURCE_EXHAUSTED`) from an exhausted
 * account, so the code has to be decided here rather than read back later.
 */
export function buildProviderRunError(messages: Iterable<readonly [string, string]>): RunErrorDto {
  const providers = Object.create(null) as Record<string, RunProviderErrorDto>
  for (const [name, msg] of messages) {
    providers[name] = { ...parseProviderErrorMessage(msg), code: classifyProviderErrorMessage(msg) }
  }
  return { providers }
}

/** The stored error entry of a provider a run skipped because it keeps failing on its account. */
export function skippedProviderRunError(provider: string, streak: ProviderAccountStreak): RunProviderErrorDto {
  return {
    message: `Not called: ${provider} failed on its account (${streak.code}) in each of its last ${streak.consecutiveRuns} runs. `
      + `It is called again after ${streak.retryAfter}, or as soon as a new key, model or endpoint is saved for it `
      + `(\`canonry settings provider ${provider} --api-key <key>\`, or \`--model <model>\` or \`--base-url <url>\` in place of the key). `
      + 'Pass force to call it now (`canonry run <project> --force`).',
    code: streak.code,
    skipped: true,
  }
}

/**
 * `error` with an entry for each provider the run skipped. A skip replaces any
 * other entry for the same provider: a provider the run never called cannot
 * have failed in it.
 */
export function withSkippedProviders(error: RunErrorDto, skipped: Readonly<Record<string, ProviderAccountStreak>>): RunErrorDto {
  const entries = Object.entries(skipped)
  if (entries.length === 0) return error
  return {
    ...error,
    providers: {
      ...error.providers,
      ...Object.fromEntries(entries.map(([provider, streak]) => [provider, skippedProviderRunError(provider, streak)])),
    },
  }
}

/** Serialize a `RunErrorDto` for the `runs.error` DB column. */
export function serializeRunError(err: RunErrorDto): string {
  return JSON.stringify(err)
}

/**
 * One-line, human-readable summary of a `RunErrorDto`.
 * Use this anywhere a single string slot displays an error (CLI status
 * lines, toast notifications, table cells) so the structured shape never
 * leaks as `[object Object]`.
 */
export function formatRunErrorOneLine(err: RunErrorDto): string {
  if (err.providers) {
    const entries = Object.entries(err.providers)
    if (entries.length === 1) {
      const [provider, detail] = entries[0]!
      return `${provider}: ${detail.message}`
    }
    if (entries.length > 1) {
      return entries.map(([p, d]) => `${p}: ${d.message}`).join(' • ')
    }
  }
  return err.message ?? 'Run failed.'
}

export const groundingSourceSchema = z.object({
  uri: z.string(),
  title: z.string(),
})

export type GroundingSource = z.infer<typeof groundingSourceSchema>

/**
 * A page an engine's search listed or opened while answering. Retrieval is
 * not citation: a retrieved page shows what the engine could see, never that
 * the answer relied on it. Citation readers use `groundingSources` and
 * `citedDomains`; nothing derives either from this list.
 */
export const retrievedSourceSchema = z.object({
  uri: z.string(),
  title: z.string(),
  /** `search-result`: listed by one of the engine's searches. `page-read`: opened by the engine. */
  kind: z.enum(['search-result', 'page-read']),
  /** The search that listed it; null for a page read, or when one call ran several searches. */
  query: z.string().nullable(),
})

export type RetrievedSource = z.infer<typeof retrievedSourceSchema>

/**
 * Whether a provider actually honoured the `LocationContext` a plan-aware run
 * requested, per the `query_snapshots.supported_context` column. Null on the
 * snapshot means the run asked for no location, or the provider does not
 * forward one at all — see `location` on the same DTO, which only ever
 * carries the requested label when this is non-null.
 */
export const supportedLocationContextSchema = z.object({
  status: z.enum(['applied', 'ignored', 'browser-implicit', 'unknown']),
  resolved: locationContextSchema.nullable().optional(),
})
export type SupportedLocationContext = z.infer<typeof supportedLocationContextSchema>

export const querySnapshotDtoSchema = z.object({
  id: z.string(),
  runId: z.string(),
  queryId: z.string(),
  query: z.string().optional(),
  provider: providerNameSchema,
  citationState: citationStateSchema,
  answerMentioned: z.boolean().optional(),
  /** @deprecated legacy name for `mentionState`; same data, kept for backwards compatibility. */
  visibilityState: visibilityStateSchema.optional(),
  /** Mention state for this snapshot — see `mentionStateSchema`. Prefer this over the legacy `visibilityState`. */
  mentionState: mentionStateSchema.optional(),
  transition: computedTransitionSchema.optional(),
  answerText: z.string().nullable().optional(),
  citedDomains: z.array(z.string()).default([]),
  citedUrls: z.array(z.string()).nullable().default(null),
  // Spell nullable as a union so the OpenAPI generator preserves null on the
  // enum (rather than dropping `nullable` from an enum reference).
  captureStatus: z.union([citedUrlCaptureStatusSchema, z.null()]).default(null),
  sourceCount: z.number().int().nonnegative().nullable().default(null),
  resolvedCount: z.number().int().nonnegative().nullable().default(null),
  captureVersion: z.number().int().positive().nullable().default(null),
  // Whether retrieval ran, and the search policy the request was built under.
  // Orthogonal to `captureStatus`: extraction can complete having found zero
  // sources, which says nothing about whether a search happened. Null on rows
  // written before these were recorded — see RETRIEVAL_CONTRACT_UNRECORDED.
  // Spelled as unions so the OpenAPI generator preserves null on the enums.
  retrievalStatus: z.union([retrievalStatusSchema, z.null()]).default(null),
  retrievalContract: z.union([retrievalContractSchema, z.null()]).default(null),
  /**
   * Legacy mixed field: source-list citations plus answer-text mentions.
   * Retained for compatibility; new readers use the two explicit fields.
   */
  competitorOverlap: z.array(z.string()).default([]),
  /** Tracked competitors present in source-list citation evidence. */
  citedCompetitorDomains: z.array(z.string()).default([]),
  /** Tracked competitors present in answer prose. */
  mentionedCompetitorDomains: z.array(z.string()).default([]),
  /**
   * The competitor names (curated aliases, domain labels) and written hosts
   * that produced `mentionedCompetitorDomains`, matched server-side, so a
   * reader can highlight them without re-deriving competitor identity.
   */
  mentionedCompetitorTerms: z.array(z.string()).default([]),
  recommendedCompetitors: z.array(z.string()).default([]),
  matchedTerms: z.array(z.string()).default([]),
  /**
   * `wrong-subject` when sentiment found this answer is about another subject:
   * `matchedTerms` still lists the name it wrote, but the answer does not count
   * as mentioned. Null when no sentiment verdict changes the mention.
   */
  mentionIdentity: z.union([mentionIdentitySchema, z.null()]).default(null),
  groundingSources: z.array(groundingSourceSchema).default([]),
  searchQueries: z.array(z.string()).default([]),
  /**
   * Pages the engine's searches listed or opened for this answer, separate
   * from cited sources. Null when the engine does not report them (or the
   * answer predates capture); an empty list means it reported none.
   */
  retrievedSources: z.array(retrievedSourceSchema).nullable().default(null),
  /** The model we REQUESTED for this snapshot. Configuration, not attribution. */
  model: z.string().nullable().optional(),
  /**
   * The model the provider reported SERVING, verbatim. Null when the response
   * disclosed no identity (CDP scrapes the web UI) or when the row predates
   * capture and nothing was recoverable from its stored envelope. Never falls
   * back to `model` — that would launder configuration into an observation.
   */
  servedModel: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  /**
   * The `LocationContext` a plan-aware run asked this slot to be measured
   * under. Null on a planless row or a plan slot with no location. Compare
   * against `supportedContext` to tell "no location was requested" apart
   * from "one was requested and the provider did not honour it" — `location`
   * alone cannot make that distinction.
   */
  requestedContext: locationContextSchema.nullable().optional(),
  /** Whether `requestedContext` was actually honoured — see the schema doc. */
  supportedContext: supportedLocationContextSchema.nullable().optional(),
  /** How this answer was obtained. Null on rows that predate batch dispatch. */
  dispatchMode: z.union([providerDispatchModeSchema, z.null()]).optional(),
  /** Why the provider stopped generating, verbatim (e.g. Claude `pause_turn`). */
  stopReason: z.string().nullable().optional(),
  /** Billable usage and the price estimated when the answer was recorded. */
  usage: snapshotUsageSchema.nullable().optional(),
  /** Vendor-neutral answer evidence. Null for engines that record none and for older rows. */
  evidence: answerEvidenceSchema.nullable().optional(),
  createdAt: z.string(),
})

export type QuerySnapshotDto = z.infer<typeof querySnapshotDtoSchema>

export const snapshotListResponseSchema = z.object({
  snapshots: z.array(querySnapshotDtoSchema.extend({
    // History survives removal from the tracked basket. A plan-only execution
    // has its own identity and may never have had a linked query.
    queryId: z.string().nullable(),
    query: z.string().nullable().optional(),
    // A legacy answer without text or a stored verdict was never checked.
    answerMentioned: z.boolean().nullable().optional(),
    mentionState: z.union([mentionStateSchema, z.null()]).optional(),
    visibilityState: z.union([visibilityStateSchema, z.null()]).optional(),
    // Absent on Simple answers. Null when the pinned evidence cannot be attributed.
    measurement: projectSearchSnapshotMeasurementSchema.nullable().optional(),
  })),
  total: z.number().int().nonnegative(),
})

export type SnapshotListResponse = z.infer<typeof snapshotListResponseSchema>

// One execution can answer for several Properties. Their outcomes must remain
// independent, even when the underlying provider answer is the same.
const snapshotDiffMeasurementSchema = projectSearchTargetAttributionSchema.pick({
  queryClass: true, marketKeys: true,
}).extend({
  revision: z.number().int().positive().nullable(),
  executionId: z.string().nullable(),
  provider: z.string(),
  model: z.string().nullable(),
  executionChecksum: z.string().nullable(),
  targetKey: z.string().nullable(),
  label: z.string().nullable(),
  run1SnapshotId: z.string().nullable(),
  run2SnapshotId: z.string().nullable(),
  run1Unchecked: z.boolean(),
  run2Unchecked: z.boolean(),
})

export const snapshotDiffRowSchema = z.object({
  measurement: snapshotDiffMeasurementSchema.optional(),
  queryId: z.string().nullable(),
  query: z.string().nullable(),
  /**
   * The query's citation state in each run across its answers: `cited` when
   * any answer cites the project, `not-measured` only when no answer carries
   * sources. Null when the run has no answer for the query.
   */
  run1State: citationStateSchema.nullable(),
  run2State: citationStateSchema.nullable(),
  run1AnswerMentioned: z.boolean().nullable(),
  run2AnswerMentioned: z.boolean().nullable(),
  /** @deprecated legacy name for `run1MentionState`. */
  run1VisibilityState: visibilityStateSchema.nullable(),
  /** @deprecated legacy name for `run2MentionState`. */
  run2VisibilityState: visibilityStateSchema.nullable(),
  /** Mention state in run 1 — prefer this over the legacy `run1VisibilityState`. */
  run1MentionState: mentionStateSchema.nullable().optional(),
  /** Mention state in run 2 — prefer this over the legacy `run2VisibilityState`. */
  run2MentionState: mentionStateSchema.nullable().optional(),
  /**
   * The citation state differs between the runs. A `not-measured` side never
   * counts as a change: nothing observed whether the citation moved.
   */
  changed: z.boolean(),
  visibilityChanged: z.boolean(),
})

export type SnapshotDiffRow = z.infer<typeof snapshotDiffRowSchema>

export const snapshotDiffResponseSchema = z.object({
  run1: z.string(),
  run2: z.string(),
  diff: z.array(snapshotDiffRowSchema),
})

export type SnapshotDiffResponse = z.infer<typeof snapshotDiffResponseSchema>

/** Distinct observed query IDs, with independent ANY-answer citation and mention signals. */
export const observedQueryCountsSchema = z.object({
  totalQueries: z.number().int().nonnegative(),
  citedQueries: z.number().int().nonnegative(),
  mentionedQueries: z.number().int().nonnegative(),
  /**
   * Queries none of whose answers carries sources (an engine without web
   * access), so their citation was never measured. `citedQueries` is out of
   * `totalQueries` minus these. Omitted by servers before it existed.
   */
  citationNotMeasuredQueries: z.number().int().nonnegative().optional(),
})
export type ObservedQueryCounts = z.infer<typeof observedQueryCountsSchema>

/**
 * Observed query counts split by query class. Branded and non-brand queries
 * never share a denominator, so a summary leads with `nonBrand` and keeps
 * `branded` as its own figure. A query with no single class counts in neither.
 */
export const runQueryCountsByClassSchema = z.object({
  nonBrand: observedQueryCountsSchema,
  branded: observedQueryCountsSchema,
  /** Observed queries with no single class (a custom portfolio query unassigned or assigned under both classes). */
  unclassifiedQueries: z.number().int().nonnegative(),
})
export type RunQueryCountsByClass = z.infer<typeof runQueryCountsByClassSchema>

/** One engine's failures so far in a run that is still going. */
export const runProviderFailureSchema = z.object({
  /** The first failure's reason, as the run's final `error` reports it. */
  message: z.string(),
  /** Queries this engine failed so far, each after its retries were spent. */
  failedQueries: z.number().int().nonnegative(),
  /** True once the run stopped calling this engine after failures in a row. */
  stopped: z.boolean(),
})
export type RunProviderFailure = z.infer<typeof runProviderFailureSchema>

export const runDetailDtoSchema = runDtoSchema.extend({
  snapshots: z.array(querySnapshotDtoSchema).optional(),
  /** Observed queries in this exact run. Null when a snapshot lacks query identity; omitted by older servers. */
  queryCounts: observedQueryCountsSchema.nullable().optional(),
  /**
   * `queryCounts` split by the class each query is listed with. Null when
   * `queryCounts` is null, or when no observed query has a class (the project
   * has no usable brand name, so its counts can only be pooled); omitted by
   * older servers.
   */
  queryCountsByClass: runQueryCountsByClassSchema.nullable().optional(),
  /**
   * While the run is queued or running: each engine that has failed so far,
   * keyed by provider, so a reader sees why answers are missing before the run
   * ends. Null when none has, or once the run finished (its `error` then
   * reports them); omitted by older servers.
   */
  providerFailures: z.record(z.string(), runProviderFailureSchema).nullable().optional(),
  /** The run's provider batches, oldest first. Empty when nothing was batched. */
  providerBatches: z.array(providerBatchSummaryDtoSchema).optional(),
  /** Usage and estimated cost per provider and price tier. Empty when no answer carries usage. */
  usage: z.array(runUsageSummaryRowSchema).optional(),
})

export type RunDetailDto = z.infer<typeof runDetailDtoSchema>

export const latestProjectRunDtoSchema = z.object({
  totalRuns: z.number().int().nonnegative(),
  run: runDetailDtoSchema.nullable(),
  /** Whether the next full sweep would be admitted, and which providers it would skip. Absent from servers before it existed. */
  admission: runAdmissionDtoSchema.optional(),
  /** Admission for a manual full sweep, using the project's providers rather than a schedule override. */
  manualAdmission: runAdmissionDtoSchema.optional(),
})

export type LatestProjectRunDto = z.infer<typeof latestProjectRunDtoSchema>

const auditTimestampSchema = z.string().refine(value => !Number.isNaN(Date.parse(value)), 'Must be a valid ISO 8601 timestamp')

/** Shared additive investigation filters; pagination keeps the HTTP legacy coercion. */
export const auditHistoryQuerySchema = z.object({
  limit: z.union([z.string(), z.number()]).optional(),
  offset: z.union([z.string(), z.number()]).optional(),
  since: auditTimestampSchema.optional().describe('Inclusive ISO 8601 lower bound.'),
  until: auditTimestampSchema.optional().describe('Inclusive ISO 8601 upper bound.'),
  action: z.string().trim().min(1).optional().describe('Exact audit action filter.'),
  actionPrefix: z.string().trim().min(1).optional().describe('Literal audit action prefix; percent and underscore are not wildcards.'),
  actor: z.string().trim().min(1).optional().describe('Exact actor, or api for legacy API, API-key, and user actors.'),
  actorClass: z.enum(['person', 'automatic', 'all']).optional().describe('Filter audit entries by origin class: person, automatic, or all (default).'),
  entityType: z.string().trim().min(1).optional().describe('Exact entity type filter.'),
  entityId: z.string().trim().min(1).optional().describe('Exact entity identity filter.'),
  excludeEntityTypes: z.preprocess(value => {
    const items: readonly unknown[] | null = typeof value === 'string' ? [value] : Array.isArray(value) ? value : null
    return items ? [...new Set(items.flatMap((item): unknown[] => typeof item === 'string' ? item.split(',').map(part => part.trim()) : [item]))] : value
  }, z.array(z.string().min(1))).optional(),
})
export type AuditHistoryQuery = z.infer<typeof auditHistoryQuerySchema>
export type AuditHistoryOptions = Omit<AuditHistoryQuery, 'limit' | 'offset'> & { limit?: number; offset?: number }

export const auditLogEntrySchema = z.object({
  id: z.string(),
  project: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  actor: z.string(),
  action: z.string(),
  entityType: z.string(),
  entityId: z.string().nullable().optional(),
  diff: z.unknown().optional(),
  /** Originating HTTP client, when available (dashboard browser, CLI, MCP, or external script). */
  userAgent: z.string().nullable().optional(),
  /** Optional caller-supplied correlation key for grouping related mutations. */
  actorSession: z.string().nullable().optional(),
  /** Server-issued request correlation id for an HTTP mutation. */
  requestId: z.string().nullable().optional(),
  /** API credential id used to authenticate an HTTP mutation, when applicable. */
  credentialId: z.string().nullable().optional(),
  createdAt: z.string(),
})

export type AuditLogEntry = z.infer<typeof auditLogEntrySchema>
