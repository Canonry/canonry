import { z } from 'zod'
import { ProviderErrorCodes, providerErrorCodeSchema, type MissingAnswersRetry } from './provider-errors.js'
import { observedQueryCountsSchema, runPreviewDtoSchema, runProviderFailureSchema, runQueryCountsByClassSchema, runStatusSchema } from './run.js'
import { calendarRecurrenceSchema } from './schedule.js'
import { describeSiteCrawlTermination, siteAuditRunPhaseSchema } from './technical-aeo.js'

/**
 * Where one setup track stands: the status of the project's latest non-probe
 * run of that kind, or `not_started` when it has none. There are no
 * setup-only states: a track the operator passed over is still `not_started`.
 */
export const setupTrackStateSchema = z.enum(['not_started', ...runStatusSchema.options])
export type SetupTrackState = z.infer<typeof setupTrackStateSchema>
export const SetupTrackStates = setupTrackStateSchema.enum

/**
 * Why a new AI Visibility check cannot start right now, from the same
 * readiness the run preview reports: no engine it would call can run, nothing
 * is tracked, an edited Advanced Measurement draft is not published, or every
 * engine it would call keeps failing on its account.
 */
export const aiVisibilitySetupBlockerSchema = z.enum(['no_engine', 'no_queries', 'plan_unpublished', 'engines_failing'])
export type AiVisibilitySetupBlocker = z.infer<typeof aiVisibilitySetupBlockerSchema>
export const AiVisibilitySetupBlockers = aiVisibilitySetupBlockerSchema.enum

/**
 * The step the server suggests next. Agent Readiness comes first: run or retry
 * its audit scan. Then AI Visibility: clear its blocker (connect an engine, add
 * queries, publish the plan, repair failing engines), run the first check, or
 * repair a failed one. `wait` while either track is queued or running, then
 * `open_project` once both have finished.
 */
export const projectSetupNextActionSchema = z.enum([
  'run_agent_readiness',
  'retry_agent_readiness',
  'connect_engine',
  'add_queries',
  'publish_plan',
  'run_ai_visibility',
  'repair_ai_visibility',
  'wait',
  'open_project',
])
export type ProjectSetupNextAction = z.infer<typeof projectSetupNextActionSchema>
export const ProjectSetupNextActions = projectSetupNextActionSchema.enum

const countSchema = z.number().int().nonnegative()

/**
 * What repeats a track on its own: the project's schedule for the track's run
 * kind. `enabled: false` is a paused schedule, which keeps its timing and has
 * no next run. The timing is `recurrence`, or `cronExpr` (with the `preset` it
 * came from) when that is null.
 */
export const setupTrackScheduleSchema = z.object({
  enabled: z.boolean(),
  preset: z.string().nullable(),
  cronExpr: z.string(),
  recurrence: calendarRecurrenceSchema.nullable(),
  timezone: z.string(),
  nextRunAt: z.string().nullable(),
}).strict()
export type SetupTrackSchedule = z.infer<typeof setupTrackScheduleSchema>

/** The Agent Readiness audit scan track: the latest non-probe `site-audit` run. */
export const agentReadinessSetupTrackSchema = z.object({
  state: setupTrackStateSchema,
  runId: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  /**
   * Stored progress of the scan while it is queued or running, null otherwise.
   * Raw counters from its latest crawl attempt, never a percentage: the
   * counters are null until an attempt exists, and `pageLimit` is the page
   * budget the scan was started with (null when it recorded none).
   */
  progress: z.object({
    phase: siteAuditRunPhaseSchema,
    pagesFound: countSchema.nullable(),
    pagesChecked: countSchema,
    pageLimit: z.number().int().positive().nullable(),
    linksFound: countSchema.nullable(),
    pagesFailed: countSchema.nullable(),
  }).strict().nullable(),
  /**
   * The scan's own scorecard once it completed or stopped partway (partial),
   * null otherwise. `score` is the 0-100 Agent Readiness score the score read
   * reports for this run, null when the scan scored no page.
   */
  result: z.object({
    score: z.number().nullable(),
    pagesScored: countSchema,
  }).strict().nullable(),
  /** Stop reason from a partial scan’s stored snapshot. */
  termination: z.string().optional(),
  /** Recorded failure or no-score explanation, when available. */
  error: z.string().nullable(),
  /** What repeats the scan, null when nothing does. Omitted by older servers. */
  schedule: setupTrackScheduleSchema.nullable().optional(),
  /** The most pages a repeated scan reads: the page limit saved with the project, null for the full site. Omitted by older servers. */
  schedulePageLimit: z.number().int().positive().nullable().optional(),
}).strict()
export type AgentReadinessSetupTrack = z.infer<typeof agentReadinessSetupTrackSchema>

/** Whether a scan measured something a repeat can be compared with: it scored at least one page. */
export function scanWorthRepeating(track: Pick<AgentReadinessSetupTrack, 'result'>): boolean {
  return (track.result?.pagesScored ?? 0) > 0
}

/** A page error and the crawl's stop reason can both explain the same run. */
export function agentReadinessDiagnosticLines(track: AgentReadinessSetupTrack): string[] {
  const lines = track.error ? [track.error] : []
  if (track.state === 'partial' && (track.termination || lines.length === 0)) {
    lines.push(describeSiteCrawlTermination(track.termination ?? null))
  }
  return lines
}

/**
 * Where the model an engine runs is chosen, so where another one takes effect:
 * the published measurement plan, the project's own engines (which hold every
 * OpenRouter model), or the engine's connection.
 */
export const engineModelSourceSchema = z.enum(['plan', 'project', 'connection'])
export type EngineModelSource = z.infer<typeof engineModelSourceSchema>
export const EngineModelSources = engineModelSourceSchema.enum

/**
 * The AI Visibility check track: the latest non-probe `answer-visibility`
 * check. A check that measured every location is one sweep of sibling runs
 * that share `createdAt`, one per location, and the track reads the sweep as
 * one check: queued or running while any run is, then completed, partial (some
 * runs saved results), cancelled or failed.
 */
export const aiVisibilitySetupTrackSchema = z.object({
  state: setupTrackStateSchema,
  /** The latest check's run (for a sweep, its newest run id); null before any. */
  runId: z.string().nullable(),
  /** Every run of the latest check, newest first: one per location for a sweep, otherwise `[runId]`. Empty before any. */
  runIds: z.array(z.string()),
  /** When the check's first run started, and, once none is active, when its last run finished. */
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  /**
   * The project's baseline: the first check to finish with a result (completed
   * or partial, never a probe), named as `runId` names a check, whatever state
   * the latest check is in; null before any. The latest check is the baseline
   * when `runId` equals it. Clients word a failed, stopped or new check by it.
   */
  baselineRunId: z.string().nullable(),
  /**
   * How the project measures: `simple` asks its tracked queries, `advanced`
   * measures its published Advanced Measurement plan, or an edited draft that
   * must be published first. Omitted by older servers.
   */
  mode: runPreviewDtoSchema.shape.mode.optional(),
  /**
   * Why a new check cannot start right now, the first an operator must fix:
   * an unpublished plan, then no engine, then no queries. Null when a check can
   * start, and while one is queued or running.
   */
  blockedBy: aiVisibilitySetupBlockerSchema.nullable(),
  /**
   * Engines (provider names, sorted). While a check is queued or running: the
   * engines it calls, its frozen roster less the engines it skips (a Simple
   * check freezes its roster when it starts, so a queued one reports the
   * engines a new check would call). Otherwise: the engines a new check would
   * call. Empty when it would call none.
   */
  engines: z.array(z.string()),
  /**
   * The tracked queries by the class the query list reports (text-classified,
   * or stored on an active Advanced plan's assignments). `unclassified` has no
   * single class. The two classes never share a denominator.
   */
  queries: z.object({
    total: countSchema,
    nonBrand: countSchema,
    branded: countSchema,
    unclassified: countSchema,
  }).strict(),
  /**
   * While the check is queued or running: answers saved so far, and the answers
   * it set out to collect, recorded when it started (null until then, and on
   * checks from before it was recorded). A sweep sums its runs, and its planned
   * answers stay null until every run recorded them. Null otherwise.
   */
  progress: z.object({
    answersSaved: countSchema,
    answersPlanned: countSchema.nullable(),
  }).strict().nullable(),
  /** While the check is queued or running: each engine failing so far, as the run detail reports it (a sweep sums each engine's failed queries across its runs). Null otherwise. */
  providerFailures: z.record(z.string(), runProviderFailureSchema).nullable(),
  /**
   * Once the check completed or stopped partway (partial): the answers it saved,
   * the distinct engines that answered, and its observed query counts exactly as
   * the run detail reports them. `queryCountsByClass` keeps non-brand and branded
   * apart; it is null when no observed query has a class (no usable brand name),
   * and both are null when an answer lacks query identity. A sweep counts every
   * run that saved results, each query once. Null in every other state.
   */
  result: z.object({
    answers: countSchema,
    engines: countSchema,
    queryCounts: observedQueryCountsSchema.nullable(),
    queryCountsByClass: runQueryCountsByClassSchema.nullable(),
  }).strict().nullable(),
  /**
   * Why the check failed. In a partial check: why answers are missing that no
   * engine is to blame for, such as a location that was cancelled, refused by
   * the daily limit or cut off by a restart, so one of `error` and
   * `failedEngines` always says why (older servers leave both out). Null in
   * every other state.
   */
  error: z.string().nullable(),
  /**
   * Why engines failed in a check that failed or stopped partway (partial),
   * engine by engine, from its stored error and sorted by engine. `code` is the
   * failure kind classified when it happened, null on errors stored before kinds
   * were recorded. `skipped` marks an engine the check did not call because it
   * kept failing on its account. An engine is listed after its first failed
   * query: `answers` counts what it answered in the same check. `modelChosenIn`
   * says where to replace a missing model. `heldUntil` is until when a new check
   * would leave the engine out, because its account keeps failing (the run
   * admission's `retryAfter`); null when the next check asks it, or no longer
   * needs it. A sweep lists each engine once, with the failure to act on first.
   * Null in every other state, when the stored error names no engine, and on
   * partial checks from older servers, which also omit `answers`,
   * `modelChosenIn` and `heldUntil`.
   */
  failedEngines: z.array(z.object({
    provider: z.string(),
    code: providerErrorCodeSchema.nullable(),
    message: z.string(),
    skipped: z.boolean(),
    answers: countSchema.optional(),
    modelChosenIn: engineModelSourceSchema.optional(),
    heldUntil: z.string().nullable().optional(),
  }).strict()).nullable(),
  /**
   * Whether a partial check's missing answers can still be added to it with
   * `cnry run fill <runId>`, by the rules that command applies: the latest check
   * of the published plan, started less than a day ago, and not being filled
   * already. An engine's daily limit does not change it; the command names it.
   * False in every other state. Omitted by older servers.
   */
  fillable: z.boolean().optional(),
  /** Whether a partial check's missing answers are being added to it right now. Omitted by older servers. */
  filling: z.boolean().optional(),
  /** What repeats the check, null when nothing does. Omitted by older servers. */
  schedule: setupTrackScheduleSchema.nullable().optional(),
}).strict()
export type AiVisibilitySetupTrack = z.infer<typeof aiVisibilitySetupTrackSchema>

/** Whether a check saved answers a repeat can be compared with, and the next one could start as things stand. */
export function checkWorthRepeating(track: Pick<AiVisibilitySetupTrack, 'result' | 'blockedBy'>): boolean {
  return (track.result?.answers ?? 0) > 0 && track.blockedBy === null
}

/**
 * How the answers a check is missing are collected: added to a partial check
 * that can still be filled, otherwise with a new check, and 'none' while they
 * are being added. A missing model needs a new check, since a fill asks the
 * model the check started with.
 */
export function missingAnswersRetry(track: Pick<AiVisibilitySetupTrack, 'fillable' | 'filling' | 'failedEngines'>): MissingAnswersRetry {
  if (track.filling) return 'none'
  const modelMissing = track.failedEngines?.some(engine => engine.code === ProviderErrorCodes.MODEL_UNAVAILABLE) ?? false
  return track.fillable === true && !modelMissing ? 'fill' : 'check'
}

/**
 * Whether a new check could bring what the latest one is missing. An engine
 * that failed counts unless the next check would leave it out.
 */
export function newCheckHelps(track: Pick<AiVisibilitySetupTrack, 'state' | 'error' | 'failedEngines' | 'filling'>): boolean {
  const asked = track.failedEngines?.some(engine => !engine.heldUntil) ?? false
  return checkHelps(track.state, track.filling === true, track.error !== null || asked)
}

/**
 * `newCheckHelps` from its facts: always after a check that failed, and after a
 * partial one when the next check would ask for something it is missing, unless
 * a fill is adding that now, which a new check would stop.
 */
export function checkHelps(state: SetupTrackState, filling: boolean, asksMissing: boolean): boolean {
  if (state === SetupTrackStates.failed) return true
  return state === SetupTrackStates.partial && !filling && asksMissing
}

/**
 * One project's first-run setup, read from stored state only: the Agent
 * Readiness audit scan and the AI Visibility check (neither gates the other),
 * and the step the server suggests next. No provider calls, crawls or writes.
 */
export const projectSetupDtoSchema = z.object({
  project: z.object({
    name: z.string(),
    displayName: z.string().nullable(),
    canonicalDomain: z.string(),
  }).strict(),
  /** Each track has produced a result (a completed or partial non-probe run) at least once. A newer run in progress does not undo it. */
  complete: z.boolean(),
  /** When the first result arrived: `finishedAt` of the first completed or partial non-probe audit scan or AI Visibility check to finish; null before any. */
  firstResultAt: z.string().nullable(),
  nextAction: projectSetupNextActionSchema,
  tracks: z.object({
    agentReadiness: agentReadinessSetupTrackSchema,
    aiVisibility: aiVisibilitySetupTrackSchema,
  }).strict(),
}).strict()
export type ProjectSetupDto = z.infer<typeof projectSetupDtoSchema>
