import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm'
import type { DatabaseClient } from '@canonry/canonry-db'
import { recordSentimentCompletion, parseJsonColumn, providerBatches, providerBatchRequests, runFills, runs, queries, competitors, projects, querySnapshots, siteCrawlAttempts, usageCounters } from '@canonry/canonry-db'
import type { PricingTier, ProviderAccountStreak, ProviderBatchRequestOutcome, ProviderBatchResultLine, ProviderBatchStatus, ProviderBatchSubmitResult, ProviderDispatchMode, ProviderErrorCode, ProviderName, LocationContext, MeasurementRunManifestV1, RawQueryResult, RunCompletionOrigin, RunFillStatus, RunProviderErrorDto, RunStatus, TrackedQueryRequest } from '@canonry/canonry-contracts'
import {
  modelIdSchema, type PublicModelCatalog, AppError, PricingTiers, PromptRefusedError, ProviderBatchRequestOutcomes, ProviderBatchStatuses, ProviderBatchSubmitError, ProviderDispatchModes, RunFillStatuses, RUN_FILL_PROVIDER_BREAKER, buildSnapshotUsage, formatRunErrorOneLine, noProvider, ownValue, parseRunError, resolveProviderModel } from '@canonry/canonry-contracts'
import { CITED_URL_CAPTURE_VERSION, ONBOARDING_FLOW_VERSION, RunKinds, RunStatuses, RunTriggers, competitorIdentityAliases, competitorLabelFromDomain, computeCompetitorOverlap, extractRecommendedCompetitors, type CompetitorIdentityInput, bucketOnboardingCount, buildSimpleMeasurementDefinition, classifyProviderErrorMessage, mostActionableProviderErrorCode, withSkippedProviders, buildProviderRunError, buildRunErrorFromMessages, determineAnswerMentioned, isSearchLocationIgnored, isBrowserProvider, normalizeMeasurementExecutionQueryText, parseMeasurementRunManifestV1, providerSupportsLocationContext, serializeRunError, describeError } from '@canonry/canonry-contracts'
import { answerIdentityChanged, answerIdentityFrom, backfillProjectAnswerMentions, captureSimpleMeasurementDefinition, createRunCompetitorResolver, measurementRunSlotState, measurementSlotKey, newerFullSweep, readAnswerIdentity, readMarketCompetitorNames, type AnswerIdentityFingerprint, type RunCompetitors } from '@canonry/canonry-api-routes'
import type { ProviderRegistry, RegisteredProvider } from './provider-registry.js'
import { ProviderFailureBreaker } from './provider-failure-breaker.js'
import { trackEvent } from './telemetry.js'
import { buildProviderOutcomeProps, buildRunCompletedProps, buildSiteAuditCompletedProps, describeRunFailure, failureStreakSampling, hashDomain, runFailureSite, telemetryConnectionName, type RunAnswerUsage, type RunPhaseTimings } from './run-telemetry.js'
import { createLogger } from './logger.js'
import { ProviderExecutionGate, getSharedProviderExecutionGate } from './provider-execution-gate.js'
import { getCurrentUsageDay, releaseDailyQueryQuota, reserveDailyQueryQuota } from './usage-quota.js'
import { adapterConnectionName, hasDirectCitedUrls, isEligibleFor, isOpenRouterRoute, LocationTreatmentStatuses, ProviderWorkflows, type RetrievalStatus } from '@canonry/canonry-contracts'
import { adapterSupportsBatch } from './provider-batch-config.js'
import { determineCitationState } from './citation-utils.js'
import { captureCitedUrls, type CitedUrlCapture } from './cited-url-capture.js'

const log = createLogger('JobRunner')

class RunCancelledError extends Error {
  constructor(runId: string) {
    super(`Run ${runId} was cancelled`)
    this.name = 'RunCancelledError'
  }
}

export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return
  const cap = Math.max(1, Math.min(limit, items.length))
  let cursor = 0
  const next = async (): Promise<void> => {
    for (;;) {
      const idx = cursor++
      if (idx >= items.length) return
      await worker(items[idx]!)
    }
  }
  await Promise.all(Array.from({ length: cap }, next))
}

interface SweepQueue {
  run(task: () => Promise<void>): Promise<void>
}

/**
 * An API sweep keeps one waiter per provider behind its active calls. Pull at
 * dispatch so the shared gate can raise or lower capacity during the run, and
 * another project joins behind at most one waiting query from this producer.
 * The gate drains its FIFO iteratively, including work added during dispatch.
 */
function runSweepSlots<T>(
  items: readonly T[],
  worker: (item: T, queue: SweepQueue) => Promise<void>,
  gate: ProviderExecutionGate,
  cancelled: AbortSignal,
  admit: () => void,
  stopped: () => boolean,
): Promise<void> {
  if (!items.length) return Promise.resolve()
  const cancelReason = () => (
    cancelled.reason instanceof Error
      ? cancelled.reason
      : new DOMException('Sweep canceled', 'AbortError')
  )
  if (cancelled.aborted) return Promise.reject(cancelReason())
  const breaker = new AbortController()
  const signal = AbortSignal.any([cancelled, breaker.signal])
  return new Promise<void>((resolve, reject) => {
    let cursor = 0
    let pending = 0
    function pull() {
      if (cursor === items.length || signal.aborted) return
      let advanced = false
      const advance = () => {
        if (advanced) return
        advanced = true
        pull()
      }
      const queue: SweepQueue = {
        async run(task) {
          try {
            await gate.run(async () => {
              advance()
              try {
                await task()
              } finally {
                // Remove the waiter before the gate charges another minute slot.
                // Already dispatched calls still finish and record their results.
                if (stopped()) breaker.abort()
              }
            }, signal, admit)
          } catch (error) {
            if (!breaker.signal.aborted || error !== breaker.signal.reason) throw error
          }
        },
      }
      pending++
      void worker(items[cursor++]!, queue).then(() => {
        // Guard against a worker returning without calling queue.run().
        if (!advanced && !signal.aborted) advance()
        if (--pending === 0) {
          if (cancelled.aborted) reject(cancelReason())
          else resolve()
        }
      }, reject)
    }
    pull()
  })
}

const PROVIDER_FANOUT_DEFAULT = 8
const BATCH_INGEST_CHUNK_SIZE = 32
const BATCH_INGEST_PAYLOAD_BYTES = 1024 * 1024

/**
 * One expected slot of a run's frozen manifest, ready to dispatch: one
 * question, in one context, on one provider.
 *
 * `queryId` is best-effort: the slot names a question by text, and the tracked
 * row that text came from may have been deleted since the plan was published.
 * A missing row leaves the snapshot's `query_id` null — `query_text` and the
 * execution id keep the row self-describing either way.
 */
interface PlanExecutionUnit {
  executionId: string
  queryText: string
  context: LocationContext | null
  queryId: string | null
  /** The model frozen onto this slot at queue time, when the project pinned one. */
  requestedModel: string | undefined
}

/**
 * The identity a run's answers are scored against. Every path that records
 * into a run builds it through `runRecordingContext`, so an answer recorded
 * after the sweep (by a fill) is matched exactly like one the sweep recorded.
 */
interface RunRecordingContext {
  runId: string
  /**
   * What this context scores with (`answerIdentityFrom`), so its writer can
   * tell whether the identity changed after it read it
   * (`JobRunner.reconcileRunAnswerFields`).
   */
  identity: AnswerIdentityFingerprint
  allDomains: string[]
  citationOwnership: NonNullable<typeof runs.$inferSelect.citationOwnership>
  /**
   * The competitors one answer is scored against: the project list plus the
   * plan pins of the groups whose properties use that question.
   */
  competitorsFor: (executionId: string | null) => RunCompetitors
  allBrandNames: string[]
}

/** What `recordSlot` needs: the run's identity and where a recorded answer is reported. */
interface SlotRecordingContext extends RunRecordingContext {
  onInserted: () => void
  /** Present only when completing a partial run in place. */
  fill?: {
    onOutcome: (provider: ProviderName, ok: boolean) => void
  }
}

/** What `executePlanSlot` needs from the run it is recording into. */
interface PlanSlotContext extends SlotRecordingContext {
  executionGates: ReadonlyMap<ProviderName, ProviderExecutionGate>
  providerDispatchCounts: Map<ProviderName, number>
  providerErrors: Map<ProviderName, string>
  /** Each provider's first refused query (`PromptRefusedError`), which is not a failure (`addRefusals`). */
  refusals: Map<ProviderName, string>
  /** A sweep's breaker for providers that keep failing; a fill has its own (`fill`). */
  breaker?: ProviderFailureBreaker
  /** A sweep's sync call latencies for `run.completed`; a fill reports none. */
  callLatencies?: Map<ProviderName, number[]>
  fill?: {
    shouldSkip: (provider: ProviderName, executionId: string) => boolean
    onOutcome: (provider: ProviderName, ok: boolean) => void
  }
}

/** How the answer being recorded was obtained, stored on its row. */
interface SlotDispatch {
  /**
   * Insert with ON CONFLICT DO NOTHING. A path that can be handed an answer
   * for a slot that is already written records nothing rather than failing.
   * A sweep leaves it off, so a slot written behind its back surfaces as that
   * provider's error instead of being skipped silently.
   */
  idempotent: boolean
  mode: ProviderDispatchMode
  /** The `provider_batches` row that produced the answer; null for a sync call. */
  providerBatchId: string | null
  /** The price tier the answer was billed at, for its cost estimate. */
  pricingTier: PricingTier
}

interface PreparedSlot {
  snapshot: typeof querySnapshots.$inferInsert
  report: (inserted: boolean) => void
}

interface PreparedBatchLine {
  requestId: string
  slot: PreparedSlot | null
  outcome: ProviderBatchRequestOutcome
  error: string | null
  report?: () => void
}

const SYNC_SLOT_DISPATCH: SlotDispatch = {
  idempotent: false,
  mode: ProviderDispatchModes.sync,
  providerBatchId: null,
  pricingTier: PricingTiers.standard,
}

/**
 * The dispatch columns of a planless answer. Additive only: a planless run is
 * always a sync call at the standard price, and nothing else in its insert
 * changes.
 */
function planlessDispatchColumns(registeredProvider: RegisteredProvider, raw: RawQueryResult) {
  return {
    dispatchMode: ProviderDispatchModes.sync,
    stopReason: raw.stopReason ?? null,
    usage: buildSnapshotUsage(raw.usage, {
      provider: registeredProvider.adapter.name,
      model: raw.model,
      tier: PricingTiers.standard,
      overrides: registeredProvider.config.pricing,
    }),
  }
}

/**
 * Whether a requested location did not reach the answer. An answer service
 * records what it sent; anything short of every field is not applied. Other
 * routes keep their existing rules.
 */
function isRequestedLocationUnapplied(providerName: string, raw: RawQueryResult, retrievalStatus: RetrievalStatus): boolean {
  if (raw.evidence) return raw.evidence.location.status !== LocationTreatmentStatuses.applied
  return isOpenRouterRoute(providerName) || isSearchLocationIgnored(providerName, retrievalStatus)
}

const HOUR_MS = 60 * 60 * 1000

/**
 * Batch statuses that still hold a run open: a submit in flight, or a batch
 * the poller owns. A run finalizes only once none of its batches is in one.
 */
const RUN_HOLDING_BATCH_STATUSES: ProviderBatchStatus[] = [
  ProviderBatchStatuses.submitting,
  ProviderBatchStatuses.submitted,
  ProviderBatchStatuses.ended,
]

/** Lines the provider returned no answer for. Per every provider's docs they are not billed. */
const UNBILLED_OUTCOMES: readonly ProviderBatchRequestOutcome[] = [
  ProviderBatchRequestOutcomes.errored,
  ProviderBatchRequestOutcomes.expired,
  ProviderBatchRequestOutcomes.canceled,
]

/** Lines whose slot stayed missing: unanswered, or answered unreadably (billed). */
const UNRECORDED_OUTCOMES: readonly ProviderBatchRequestOutcome[] = [
  ...UNBILLED_OUTCOMES,
  ProviderBatchRequestOutcomes.parse_failed,
]

function unansweredOutcome(type: Exclude<ProviderBatchResultLine['type'], 'succeeded'>): ProviderBatchRequestOutcome {
  switch (type) {
    case 'errored': return ProviderBatchRequestOutcomes.errored
    case 'expired': return ProviderBatchRequestOutcomes.expired
    case 'canceled': return ProviderBatchRequestOutcomes.canceled
  }
}

/** What a batch's ledger shows was handled. A line with no outcome was never read. */
interface BatchLedgerTally {
  /** Lines with an outcome. */
  ingestedCount: number
  recordedCount: number
  notRecorded: number
  unbilled: number
}

function tallyBatchLedger(db: DatabaseClient, batchId: string): BatchLedgerTally {
  const handled = db.select({ outcome: providerBatchRequests.outcome }).from(providerBatchRequests)
    .where(eq(providerBatchRequests.batchId, batchId)).all()
    .flatMap(row => row.outcome === null ? [] : [row.outcome])
  return {
    ingestedCount: handled.length,
    recordedCount: handled.filter(outcome => outcome === ProviderBatchRequestOutcomes.recorded).length,
    notRecorded: handled.filter(outcome => UNRECORDED_OUTCOMES.includes(outcome)).length,
    unbilled: handled.filter(outcome => UNBILLED_OUTCOMES.includes(outcome)).length,
  }
}

function releasableBatchQuota(unbilled: number, reserved: number, released: number): number {
  return Math.max(0, Math.min(unbilled, reserved) - released)
}

/**
 * Give back the reservation of a batch's unbilled lines: never more than the
 * row reserved, and never what was already given back. Returns the count
 * released now, which the caller adds to the row's `quota_released` in the
 * same transaction.
 */
function releaseUnbilledBatchQuota(
  db: DatabaseClient,
  batch: Pick<typeof providerBatches.$inferSelect, 'quotaScope' | 'quotaPeriod' | 'quotaReserved' | 'quotaReleased'>,
  unbilled: number,
): number {
  const released = releasableBatchQuota(unbilled, batch.quotaReserved, batch.quotaReleased)
  releaseDailyQueryQuota(db, { scope: batch.quotaScope, period: batch.quotaPeriod, count: released })
  return released
}

/** One slot on its way into a batch: the exact request the sync call would send. */
interface BatchLine {
  unit: PlanExecutionUnit
  /** The id the slot froze, which its snapshot records; the batch asks for the id it resolves to. */
  requestedModel: string
  /** The `custom_id` on the wire, and the `provider_batch_requests` row id. */
  customId: string
  request: TrackedQueryRequest
  /** Serialized size of the line as the provider receives it. */
  bytes: number
}

/**
 * Ledger rows per INSERT. Each binds seven values, and SQLite refuses a
 * statement past 32,766 (4,680 rows), well inside a provider's request cap.
 */
const LEDGER_INSERT_ROWS = 1_000

/** `{"requests":[` and `]}`: what one submission adds around its lines. */
const BATCH_ENVELOPE_BYTES = 15

/** A fresh submission drops the comma that an appended line would need. */
function batchPlacement(count: number, bytes: number, lineBytes: number, maxRequests: number, maxBytes: number): 'sync' | 'split' | 'append' {
  if (BATCH_ENVELOPE_BYTES + lineBytes > maxBytes) return 'sync'
  if (count > 0 && (count >= maxRequests || bytes + lineBytes + 1 > maxBytes)) return 'split'
  return 'append'
}

/**
 * Split one model's lines into submissions no larger than the request and
 * byte limits. A line too large for any submission cannot be batched at all;
 * it is returned apart so its slot can be answered sync.
 */
function chunkBatchLines(lines: readonly BatchLine[], maxRequests: number, maxBytes: number): { chunks: BatchLine[][]; oversized: BatchLine[] } {
  const chunks: BatchLine[][] = []
  const oversized: BatchLine[] = []
  let current: BatchLine[] = []
  let currentBytes = BATCH_ENVELOPE_BYTES
  for (const line of lines) {
    const placement = batchPlacement(current.length, currentBytes, line.bytes, maxRequests, maxBytes)
    if (placement === 'sync') {
      oversized.push(line)
      continue
    }
    if (placement === 'split') {
      chunks.push(current)
      current = []
      currentBytes = BATCH_ENVELOPE_BYTES
    }
    currentBytes += line.bytes + (current.length > 0 ? 1 : 0)
    current.push(line)
  }
  if (current.length > 0) chunks.push(current)
  return { chunks, oversized }
}

/** What batch submission needs from the sweep that is submitting. */
interface BatchSubmissionContext {
  runId: string
  projectId: string
  recording: RunRecordingContext
  /** The sweep's own reservations; a batch row records the part it carries. */
  reservations: ReadonlyMap<ProviderName, { scope: string; period: string; reserved: number }>
  providerDispatchCounts: Map<ProviderName, number>
  /** Every `provider_batches` row this sweep wrote, so a failure can cancel them. */
  batchRowIds: string[]
}

/** What one ingest did. `skipped` means the batch was not waiting to be ingested. */
export type ProviderBatchIngestResult =
  | { kind: 'ingested'; recorded: number; notRecorded: number; released: number }
  | { kind: 'cancelled' }
  | { kind: 'skipped' }

type FinalRunStatus = Extract<RunStatus, 'completed' | 'partial' | 'failed'>

/** Skipped providers a run's queue froze: none on most runs. */
type SkippedProviders = Readonly<Record<string, ProviderAccountStreak>>

/**
 * The errors of the providers a run called. A provider it skipped was never
 * called, so any reason recorded for its missing answers (a restart, a gap
 * count) is not a failure of its own; its skip says why instead.
 */
function calledProviderErrors(providerErrors: ReadonlyMap<ProviderName, string>, skipped: SkippedProviders): Map<ProviderName, string> {
  return new Map([...providerErrors].filter(([provider]) => !Object.hasOwn(skipped, provider)))
}

function sweepFinalStatus(inserted: number, failed: number, shortfall: number, skipped: number): FinalRunStatus {
  if (failed > 0 || shortfall > 0 || skipped > 0) return inserted === 0 ? RunStatuses.failed : RunStatuses.partial
  return RunStatuses.completed
}

/** A fill can finish its parent only with a readable plan, no missing slots and no unbound snapshots. */
function fillFinalStatus(planned: boolean, readable: boolean, missing: number, unbound: boolean, filled: number): RunFillStatus {
  if (planned && readable && missing === 0 && !unbound) return RunFillStatuses.completed
  return filled > 0 ? RunFillStatuses.partial : RunFillStatuses.failed
}

/**
 * Gives a provider without a failure its first refused query as its error,
 * once its calls have ended. A refused query stays unmeasured, so the run is
 * partial and says why. A genuine failure of the same provider is the more
 * useful entry, so it is kept.
 */
function addRefusals(providerErrors: Map<ProviderName, string>, refusals: ReadonlyMap<ProviderName, string>): void {
  for (const [provider, message] of refusals) {
    if (!providerErrors.has(provider)) providerErrors.set(provider, message)
  }
}

/**
 * A run's terminal status and stored error from what it recorded and what
 * went wrong. Shared by both finalizers, so a batch run and a sync run that
 * end the same way are stored the same way. A skipped provider leaves the run
 * partial, like one that failed, and its entry says it was not called.
 */
function runOutcome(
  inserted: number,
  providerErrors: ReadonlyMap<ProviderName, string>,
  planShortfall: number,
  skipped: SkippedProviders,
): { status: FinalRunStatus; error: string | null } {
  const errors = calledProviderErrors(providerErrors, skipped)
  const status = sweepFinalStatus(inserted, errors.size, planShortfall, Object.keys(skipped).length)
  return {
    status,
    error: status === RunStatuses.completed ? null : serializeRunError(withSkippedProviders(buildProviderRunError(errors), skipped)),
  }
}

/**
 * Build the identity one run's answers are scored against from rows already
 * read. The sweep calls it with its own reads; a path that joins the run later
 * goes through `JobRunner.buildRunRecordingContext`, which reads them the same
 * way.
 */
function runRecordingContext(
  db: DatabaseClient,
  input: {
    runId: string
    measurementPlanVersionId: string | null
    project: Pick<typeof projects.$inferSelect, 'canonicalDomain' | 'ownedDomains' | 'ownedUrlPrefixes' | 'displayName' | 'aliases'>
    /** Stored project competitors with their curated aliases. */
    competitors: readonly CompetitorIdentityInput[]
    /** Names learned for competitors only a market pins (`readMarketCompetitorNames`). */
    marketNames: ReadonlyMap<string, readonly string[]>
  },
): RunRecordingContext {
  const identity = answerIdentityFrom(input.project, input.competitors, input.marketNames)
  // Batch results and fills can arrive in a different process after a project edit.
  // Pin only citation scoring. Alias reconciliation still uses the live mention identity.
  const ownership = { domains: identity.projectDomains, ownedUrlPrefixes: input.project.ownedUrlPrefixes }
  const scope = and(eq(runs.id, input.runId), isNull(runs.citationOwnership))
  const pinned = db.update(runs).set({ citationOwnership: ownership }).where(scope).run().changes
  const citationOwnership = pinned ? ownership : db.select({ value: runs.citationOwnership })
    .from(runs).where(eq(runs.id, input.runId)).get()?.value ?? ownership
  const resolveCompetitors = createRunCompetitorResolver(db, identity.competitors, identity.marketNames)
  return {
    runId: input.runId,
    identity: identity.fingerprint,
    allDomains: identity.projectDomains,
    citationOwnership,
    competitorsFor: executionId => resolveCompetitors(input.measurementPlanVersionId, executionId),
    allBrandNames: identity.projectBrandNames,
  }
}

interface PlanExecution {
  manifest: MeasurementRunManifestV1
  /** Slots grouped by the provider the manifest expects to answer them. */
  unitsByProvider: Map<string, PlanExecutionUnit[]>
  /** Distinct execution nodes, for telemetry. */
  nodeCount: number
}

interface RunState {
  kind: string
  status: string
  finishedAt: string | null
  error: string | null
  trigger: string
  queries: string[] | null
  measurementPlanVersionId: string | null
  measurementManifest: Record<string, unknown> | null
  /** Frozen at queue time: the providers this run sends to a batch API. */
  providerDispatchModes: Record<string, 'batch'> | null
  /** Non-null once the sweep handed the run to the batch poller. */
  pendingProviderErrors: Record<string, string> | null
  /** Frozen at queue time: providers this run does not call because each keeps failing on its account. */
  skippedProviders: Record<string, ProviderAccountStreak> | null
}

/**
 * Read the run's own frozen manifest — never today's active plan. A run that
 * was queued against revision 4 measures revision 4 even if 5 was published
 * while it sat in the queue, and it measures exactly the provider slots the
 * manifest lists, so "executed vs expected" compares like with like.
 */
function resolvePlanExecution(
  run: RunState,
  projectQueries: readonly typeof queries.$inferSelect[],
): PlanExecution | null {
  if (run.measurementPlanVersionId === null && run.measurementManifest === null) return null
  // Never spend against the current project basket for a damaged frozen run.
  if (run.measurementPlanVersionId === null || run.measurementManifest === null) {
    throw new Error('MEASUREMENT_PLAN_INCOMPLETE: missing run revision or manifest')
  }
  const manifest = parseMeasurementRunManifestV1(run.measurementManifest)
  const queryIdByText = new Map<string, string>()
  for (const row of projectQueries) {
    const key = normalizeMeasurementExecutionQueryText(row.query)
    if (!queryIdByText.has(key)) queryIdByText.set(key, row.id)
  }
  const unitsByProvider = new Map<string, PlanExecutionUnit[]>()
  const nodes = new Set<string>()
  for (const slot of manifest.expectedSlots) {
    nodes.add(slot.executionId)
    const units = unitsByProvider.get(slot.provider) ?? []
    units.push({
      executionId: slot.executionId,
      queryText: slot.queryText,
      context: slot.context,
      queryId: queryIdByText.get(normalizeMeasurementExecutionQueryText(slot.queryText)) ?? null,
      requestedModel: slot.requestedModel,
    })
    unitsByProvider.set(slot.provider, units)
  }
  return {
    manifest,
    unitsByProvider,
    nodeCount: nodes.size,
  }
}

function resolveProviderFanout(): number {
  const raw = process.env.CANONRY_PROVIDER_FANOUT
  if (!raw) return PROVIDER_FANOUT_DEFAULT
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : PROVIDER_FANOUT_DEFAULT
}

type RunExecutionContext = {
  providerCount: number
  providers: ProviderName[]
  queryCount: number
  location?: string
  /** Trigger source from the `runs` row — passed through to telemetry so
   *  scheduled vs manual vs config-apply runs can be cohorted. */
  trigger?: string
  /** Project canonical domain — hashed for telemetry; never stored raw. */
  canonicalDomain?: string
}

/** Daily provider capacity one execution reserved up front, and what it sent against it. */
interface RunQuotaReservations {
  dispatched: ReadonlyMap<ProviderName, number>
  reservations: Map<ProviderName, { scope: string; period: string; reserved: number }>
}

/** What `finalizeRun` needs: the values the execution that measured the run computed. */
export interface RunFinalization {
  runId: string
  projectId: string
  /** The run's kind, which decides whether it can be the project's activation. */
  kind: string
  /** Snapshots this execution recorded. */
  inserted: number
  providerErrors: ReadonlyMap<ProviderName, string>
  /** Expected plan slots left without an answer; 0 for a planless run. */
  planShortfall: number
  /** Providers the run did not call because each keeps failing on its account. Omitted: none. */
  skippedProviders?: SkippedProviders
  executionContext: RunExecutionContext
  startTime: number
  phases: RunPhaseTimings | undefined
  /** The caller's own reservation, released whether or not this call wins. */
  quota?: RunQuotaReservations
  /** Latency of each provider's sync calls in this execution, in ms. */
  callLatencies?: ReadonlyMap<ProviderName, readonly number[]>
}

/** Add one sync provider call's latency to a sweep's telemetry. */
function recordCallLatency(latencies: Map<ProviderName, number[]> | undefined, provider: ProviderName, startedAt: number): void {
  if (!latencies) return
  const values = latencies.get(provider) ?? []
  values.push(Math.max(0, Date.now() - startedAt))
  latencies.set(provider, values)
}

/**
 * Stable categorization for run failures, used for telemetry only.
 *
 * `abort` reasons mean the run never reached any provider work — so the
 * "failure" is a config/setup problem, not a downstream audit failure.
 * Those are emitted as `run.aborted` so they don't pollute the
 * `run.completed status=failed` rate, which should reflect real audit
 * failures (provider crashes, network errors, etc.).
 */
type RunAbortReason =
  | 'no_provider'
  | 'project_not_found'
  | 'quota_exceeded'
  | 'run_not_found'
  | 'run_not_executable'

function classifyRunAbortReason(err: unknown, message: string): RunAbortReason | undefined {
  // A missing provider is read from its code, so its message can carry the next step.
  if (err instanceof AppError && err.code === 'NO_PROVIDER') return 'no_provider'
  return classifyStoredRunAbortReason(message)
}

/**
 * The same reasons read back from a stored run error, which keeps only the
 * message: the failure streak skips runs that never reached a provider.
 */
function classifyStoredRunAbortReason(message: string): RunAbortReason | undefined {
  // `noProvider`'s cause, and the wording runs stored before it named the next step.
  if (/^No (?:runnable answer provider is configured|providers configured)\b/.test(message)) return 'no_provider'
  if (/^Project [^ ]+ not found$/.test(message)) return 'project_not_found'
  if (/^Daily quota exceeded\b/.test(message)) return 'quota_exceeded'
  if (/^Run [^ ]+ not found$/.test(message)) return 'run_not_found'
  if (/^Run [^ ]+ is not executable\b/.test(message)) return 'run_not_executable'
  return undefined
}

/** How far back `priorFailureStreak` looks; a longer streak reports as this. */
const FAILURE_STREAK_LOOKBACK = 50

/**
 * The most actionable provider error code of a run, for `run.completed`
 * telemetry, or undefined when no provider failed or was skipped. The same
 * classifier stamps each provider's `code` on the stored run error, which run
 * admission reads (`providerAccountAdmission`), so a change to its patterns
 * changes which providers are skipped and which runs are refused, not only a
 * histogram. A skipped provider counts with the account code that skipped it.
 */
function classifyProviderErrors(
  errors: ReadonlyMap<ProviderName, string>,
  skipped: SkippedProviders,
): ProviderErrorCode | undefined {
  // Shared with the query-generation route so the two never drift on what a
  // rate limit or an auth failure looks like.
  const codes = [
    ...[...errors.values()].map(classifyProviderErrorMessage),
    ...Object.values(skipped).map(streak => streak.code),
  ]
  return codes.length > 0 ? mostActionableProviderErrorCode(codes) : undefined
}

export class JobRunner {
  /**
   * Invoked exactly when `activation.completed` is emitted: the project's
   * first non-empty, non-probe answer-visibility result. The serve process
   * uses it to thank the operator once; it is a UX hook, not telemetry, so it
   * fires (and is given) independently of whether telemetry is enabled.
   */
  private readonly onFirstActivation?: () => void
  private db: DatabaseClient
  private registry: ProviderRegistry
  onRunCompleted?: (runId: string, projectId: string, opts?: { origin?: RunCompletionOrigin }) => Promise<void>
  /**
   * Runs an `executeRun` call is working on in this process, counted so a
   * stray second dispatch cannot clear the first one's claim. While a run is
   * in here the sweep still owns its outcome: the batch poller does not
   * finalize it, and `cancelRunBatches` leaves reporting its cancellation to
   * the sweep. The database marker (`pending_provider_errors`) covers the same
   * handoff across a restart.
   */
  private readonly executing = new Map<string, Set<AbortController>>()
  private readonly executingBatchRegistrations = new Map<symbol, {
    runId: string
    registrations: readonly RegisteredProvider[]
  }>()
  /** Sync call latencies of sweeps handed to the batch poller, until their run reports. */
  private readonly handedOffCallLatencies = new Map<string, ReadonlyMap<ProviderName, readonly number[]>>()

  constructor(
    db: DatabaseClient,
    registry: ProviderRegistry,
    opts?: { onFirstActivation?: () => void },
  ) {
    this.onFirstActivation = opts?.onFirstActivation
    this.db = db
    this.registry = registry
  }




  /** Claim a run for one `executeRun` call. The returned release is idempotent. */
  private enterExecution(runId: string, execution: AbortController): () => void {
    const active = this.executing.get(runId) ?? new Set<AbortController>()
    active.add(execution)
    this.executing.set(runId, active)
    return () => {
      if (active.delete(execution) && active.size === 0) this.executing.delete(runId)
    }
  }

  private isExecuting(runId: string): boolean {
    return this.executing.has(runId)
  }

  /** Reload must preserve credentials captured by a batch sweep until it settles. */
  getExecutingBatchRegistrations(): { runId: string; registration: RegisteredProvider }[] {
    return [...this.executingBatchRegistrations.values()].flatMap(({ runId, registrations }) =>
      registrations.map(registration => ({ runId, registration })),
    )
  }

  private hasProviderBatches(runId: string): boolean {
    return this.db.select({ id: providerBatches.id }).from(providerBatches)
      .where(eq(providerBatches.runId, runId)).limit(1).get() !== undefined
  }

  recoverStaleRuns(resumeGbpSync?: (runId: string, projectId: string) => boolean): void {
    // A fill the process died under never finalized. Fail the attempt only:
    // its parent stays `partial` and keeps every answer the fill recorded, so
    // a later fill picks up exactly the slots that are still missing.
    const staleFills = this.db
      .update(runFills)
      .set({ status: 'failed', finishedAt: new Date().toISOString(), error: 'Server restarted while the fill was in progress' })
      .where(inArray(runFills.status, ['queued', 'running']))
      .run()
    if (staleFills.changes > 0) log.warn('fill.recovered-stale', { count: staleFills.changes })

    // A batch caught between its row and the provider's answer may or may
    // not exist at the provider. It is never resubmitted (that could pay for
    // the same answers twice), so its slots stay missing.
    const unknownBatches = this.db
      .update(providerBatches)
      .set({
        status: ProviderBatchStatuses.unknown,
        error: 'Server restarted while the batch was being submitted; it may or may not exist at the provider, so it was not resubmitted.',
        updatedAt: new Date().toISOString(),
      })
      .where(eq(providerBatches.status, ProviderBatchStatuses.submitting))
      .run()
    if (unknownBatches.changes > 0) log.warn('batch.recovered-submitting', { count: unknownBatches.changes })

    const stale = this.db
      .select({
        id: runs.id,
        projectId: runs.projectId,
        kind: runs.kind,
        status: runs.status,
        trigger: runs.trigger,
        startedAt: runs.startedAt,
        finishedAt: runs.finishedAt,
      })
      .from(runs)
      .where(inArray(runs.status, ['running', 'queued']))
      .all()

    if (stale.length === 0) return

    const now = new Date().toISOString()
    for (const run of stale) {
      // SEO receipts and uncertain billing are recovered by SeoRuntime.
      if (run.kind === RunKinds['seo-sync']) continue
      if (run.kind === RunKinds['gbp-sync'] && run.trigger === RunTriggers.scheduled
        && run.status === RunStatuses.queued && run.startedAt === null && run.finishedAt === null
        && resumeGbpSync?.(run.id, run.projectId)) continue
      // A run that reached a provider batch is not lost with the process: its
      // batches live at the provider, and the poller resumes them.
      if (run.status === RunStatuses.running && this.recoverBatchRun(run.id)) continue
      const recovered = this.db.transaction((tx) => {
        // The status predicate is the recovery claim. Do not overwrite a
        // terminal transition made after this boot-time scan.
        const claim = tx
          .update(runs)
          .set({ status: 'failed', finishedAt: now, error: 'Server restarted while run was in progress' })
          .where(and(eq(runs.id, run.id), eq(runs.status, run.status)))
          .run()
        if (claim.changes === 0) return false

        if (run.kind === RunKinds['site-audit']) {
          // The crawl cannot resume from event receipts: they only make
          // writes idempotent within one attempt. Close the claimed attempt
          // with the parent so a reboot never leaves a zombie graph writer.
          tx
            .update(siteCrawlAttempts)
            .set({ state: 'failed', finishedAt: now, updatedAt: now, error: 'Server restarted while run was in progress' })
            .where(and(
              eq(siteCrawlAttempts.projectId, run.projectId),
              eq(siteCrawlAttempts.runId, run.id),
              inArray(siteCrawlAttempts.state, ['queued', 'running']),
            ))
            .run()
        }
        return true
      })
      if (!recovered) continue
      log.warn('run.recovered-stale', { runId: run.id, previousStatus: run.status })
      if (run.kind === RunKinds['site-audit']) this.trackRecoveredSiteAudit(run)
    }
  }

  /**
   * Boot recovery for a running run that wrote provider batches. Returns
   * false for a run that has none, which recovery fails as before.
   *
   * The run stays `running` and is handed to the poller: every slot its sweep
   * should have answered sync but did not (the sweep died with the process)
   * gets the restart as its reason, and the handoff marker is set. The poller
   * finalizes it once no batch holds it; a run whose batches all settled
   * finalizes on the poller's first pass, when the post-run pipeline is wired
   * (it is not yet, this early in boot).
   */
  private recoverBatchRun(runId: string): boolean {
    const batches = this.db.select({ id: providerBatches.id, status: providerBatches.status })
      .from(providerBatches).where(eq(providerBatches.runId, runId)).all()
    if (batches.length === 0) return false

    // Slots a batch owns, answered or not, are the batch's to explain. A
    // refused batch fell back to sync, so its slots are the sweep's again.
    const owning = batches.filter(batch => batch.status !== ProviderBatchStatuses.failed).map(batch => batch.id)
    const owned = new Set(owning.length === 0 ? [] : this.db
      .select({ executionId: providerBatchRequests.executionId, provider: providerBatches.provider })
      .from(providerBatchRequests)
      .innerJoin(providerBatches, eq(providerBatchRequests.batchId, providerBatches.id))
      .where(inArray(providerBatchRequests.batchId, owning))
      .all()
      .map(row => measurementSlotKey(row.executionId, row.provider)))
    const run = this.db.select({ pendingProviderErrors: runs.pendingProviderErrors }).from(runs).where(eq(runs.id, runId)).get()
    const pending = { ...(run?.pendingProviderErrors ?? {}) }
    for (const slot of measurementRunSlotState(this.db, runId).missing) {
      if (owned.has(measurementSlotKey(slot.executionId, slot.provider))) continue
      pending[slot.provider] ??= 'Server restarted while run was in progress'
    }
    this.db.update(runs)
      .set({ pendingProviderErrors: pending })
      .where(and(eq(runs.id, runId), eq(runs.status, RunStatuses.running)))
      .run()
    log.warn('run.recovered-batch-pending', {
      runId,
      outstanding: batches.filter(batch => RUN_HOLDING_BATCH_STATUSES.includes(batch.status)).length,
      pendingErrors: Object.keys(pending).length,
    })
    return true
  }

  /**
   * A crawl the process died under never reaches `executeSiteAudit`'s terminal
   * telemetry, so without this every interrupted audit vanishes from the data.
   * Emitted after the recovery transaction commits. `durationMs` runs from the
   * crawl's start to this recovery, so it includes the downtime and is an upper
   * bound; a run that was still queued has no start and reports 0.
   *
   * The source is set explicitly: recovery runs during server construction,
   * before `canonry serve` switches the process source to `cli-server`.
   */
  private trackRecoveredSiteAudit(run: { id: string; projectId: string; trigger: string | null; startedAt: string | null }): void {
    try {
      const startedAt = run.startedAt ? Date.parse(run.startedAt) : Number.NaN
      const project = this.db
        .select({ canonicalDomain: projects.canonicalDomain })
        .from(projects)
        .where(eq(projects.id, run.projectId))
        .get()
      trackEvent(
        'site_audit.completed',
        buildSiteAuditCompletedProps({
          status: 'failed',
          startTime: Number.isFinite(startedAt) ? startedAt : Date.now(),
          trigger: run.trigger,
          canonicalDomain: project?.canonicalDomain ?? null,
        }),
        { errorCode: 'SERVER_RESTARTED', source: 'cli-server' },
      )
    } catch (err: unknown) {
      log.warn('telemetry.recovered-site-audit-failed', { runId: run.id, error: describeError(err) })
    }
  }

  async executeRun(runId: string, projectId: string, providerOverride?: ProviderName[], locationOverride?: LocationContext | null): Promise<void> {
    const now = new Date().toISOString()
    const startTime = Date.now()
    let providerCallStart: number | undefined
    let providerCallEnd: number | undefined
    let runLocation: LocationContext | undefined
    let activeProviders: RegisteredProvider[] = []
    let projectQueries: typeof queries.$inferSelect[] = []
    let planExecution: PlanExecution | null = null
    // Manifest providers registered here that cannot run visibility sweeps.
    const planIneligibleProviders = new Set<ProviderName>()
    let runTrigger: string | undefined
    let canonicalDomain: string | undefined
    // Set once the sweep has read the identity it scores answers with.
    let recording: RunRecordingContext | undefined
    const providerDispatchCounts = new Map<ProviderName, number>()
    const providerReservations = new Map<ProviderName, { scope: string; period: string; reserved: number }>()
    const callLatencies = new Map<ProviderName, number[]>()
    // The provider batches this sweep writes, so a failure or a cancellation
    // can stop them rather than leave them billing into a run that is over.
    const batchRowIds: string[] = []
    const execution = new AbortController()
    const releaseExecution = this.enterExecution(runId, execution)
    const batchExecution = Symbol(runId)

    try {
      const existingRun = this.getRunState(runId)
      if (!existingRun) {
        throw new Error(`Run ${runId} not found`)
      }
      runTrigger = existingRun.trigger
      // A running run that already reached a provider batch is past (or in)
      // its sweep. Running it again would resubmit batches already paid for.
      if (
        existingRun.status === RunStatuses.running
        && (existingRun.pendingProviderErrors !== null || this.hasProviderBatches(runId))
      ) {
        log.warn('run.already-dispatched', { runId })
        return
      }
      if (existingRun.status === 'cancelled') {
        this.handleCancelledRun(runId, projectId, startTime, {
          providerCount: 0,
          providers: [],
          queryCount: 0,
          ...(runTrigger ? { trigger: runTrigger } : {}),
        })
        return
      }
      if (existingRun.status !== 'queued' && existingRun.status !== 'running') {
        throw new Error(`Run ${runId} is not executable from status '${existingRun.status}'`)
      }

      if (existingRun.status === 'queued') {
        this.db
          .update(runs)
          .set({ status: 'running', startedAt: now })
          .where(and(eq(runs.id, runId), eq(runs.status, 'queued')))
          .run()
      }
      this.throwIfRunCancelled(runId)

      // Fetch project
      const project = this.db
        .select()
        .from(projects)
        .where(eq(projects.id, projectId))
        .get()

      if (!project) {
        throw new Error(`Project ${projectId} not found`)
      }
      canonicalDomain = project.canonicalDomain
      // Language is execution input. Historical sentiment must not borrow today's project language.
      const sourceIdentity = this.db.select({ identity: runs.measurementExecutionIdentity }).from(runs).where(eq(runs.id, runId)).get()?.identity
      if (sourceIdentity && !sourceIdentity.language) {
        this.db.update(runs).set({ measurementExecutionIdentity: { ...sourceIdentity, language: project.language } }).where(eq(runs.id, runId)).run()
      }

      // Resolve location: explicit override > project default > none
      // locationOverride === null means explicitly no location (--no-location)
      // locationOverride === undefined means use project default
      if (locationOverride === null) {
        runLocation = undefined
      } else if (locationOverride) {
        runLocation = locationOverride
      } else {
        const projectLocations = project.locations
        if (project.defaultLocation && projectLocations.length > 0) {
          runLocation = projectLocations.find(l => l.label === project.defaultLocation)
        }
      }

      // Fetch queries for the project (scope to existingRun.queries if set)
      const scopedQueryNames = existingRun.queries
      projectQueries = scopedQueryNames
        ? this.db
            .select()
            .from(queries)
            .where(and(eq(queries.projectId, projectId), inArray(queries.query, scopedQueryNames)))
            .all()
        : this.db
            .select()
            .from(queries)
            .where(eq(queries.projectId, projectId))
            .all()

      // A run that pinned a measurement plan carries its own execution graph.
      // A run that did not gets the legacy query-by-query path below, untouched.
      planExecution = resolvePlanExecution(existingRun, projectQueries)

      // Resolve which providers to use. A manifest-pinned run measures exactly
      // the providers frozen onto its manifest at queue time — reading
      // `project.providers` here would let a provider added or removed after
      // queueing (but before this run got to the front of the queue) silently
      // change what an already-queued run measures, defeating the point of
      // freezing a manifest at all. Only a planless run honours the per-run
      // override / live project config, exactly as before.
      if (planExecution) {
        const plan = planExecution
        const manifestProviders = [...plan.unitsByProvider.keys()] as ProviderName[]
        const registered = manifestProviders
          .map(name => this.registry.get(name))
          .filter((entry): entry is RegisteredProvider => entry !== undefined)
        activeProviders = registered.filter(entry => isEligibleFor(entry.adapter, ProviderWorkflows['visibility-sweep'], 'explicit'))
        // A frozen slot the provider cannot sweep (a profile without the
        // visibility-sweep workflow) is reported as such, never as a missing provider.
        for (const entry of registered) {
          if (!activeProviders.includes(entry)) planIneligibleProviders.add(entry.adapter.name as ProviderName)
        }
      } else {
        const projectProviders = providerOverride ?? (project.providers as ProviderName[])
        activeProviders = this.registry.getForProject(projectProviders).map((entry) => {
          const override = ownValue(project.providerModels, entry.adapter.name)
          // An override stored before its model was retired resolves to the id
          // that answers now, matching what the registry holds for config.yaml.
          const model = override === undefined ? undefined : resolveProviderModel(entry.adapter.name, override)
          // Clone the registration instead of mutating the shared registry: two
          // projects can run different models through the same provider process.
          return model === undefined
            ? entry
            : { ...entry, config: { ...entry.config, model } }
        })
      }

      if (activeProviders.length === 0) {
        throw noProvider(project.name)
      }

      // Providers that keep failing on their accounts, decided when the run
      // was queued: they stay in the run's roster (its frozen definition and
      // telemetry), but nothing is dispatched to them and each is recorded as
      // skipped. A probe or a forced run skips none.
      const skipped: SkippedProviders = existingRun.skippedProviders ?? {}
      const calledProviders = activeProviders.filter(provider => !Object.hasOwn(skipped, provider.adapter.name))

      log.info('run.dispatch', {
        runId,
        providerCount: calledProviders.length,
        providers: calledProviders.map(p => p.adapter.name),
        ...(Object.keys(skipped).length > 0 ? { skippedProviders: Object.keys(skipped) } : {}),
      })

      // Fetch competitors for the project
      const projectCompetitors = this.db
        .select()
        .from(competitors)
        .where(eq(competitors.projectId, projectId))
        .orderBy(competitors.domain)
        .all()

      const competitorDomains = projectCompetitors.map(c => c.domain)
      // A plan answer is also scored against the competitors its revision pins
      // on the groups that use its question, so a project whose competitor
      // list was never filled in still measures them, market by market. The
      // planless path below keeps using exactly the project list.
      recording = runRecordingContext(this.db, {
        runId,
        measurementPlanVersionId: existingRun.measurementPlanVersionId,
        project,
        competitors: projectCompetitors,
        marketNames: readMarketCompetitorNames(this.db, projectId),
      })
      const { allDomains, allBrandNames, citationOwnership } = recording
      // The project list's curated names, for the planless path below.
      const { aliases: competitorAliases } = recording.competitorsFor(null)
      const executionContext: RunExecutionContext = {
        providerCount: activeProviders.length,
        providers: activeProviders.map(provider => provider.adapter.name),
        queryCount: planExecution?.nodeCount ?? projectQueries.length,
        ...(runLocation ? { location: runLocation.label } : {}),
        ...(runTrigger ? { trigger: runTrigger } : {}),
        ...(canonicalDomain ? { canonicalDomain } : {}),
      }

      // Reserve each provider's actual manifest slots, or the planless basket.
      // Model routes keep separate reservations against their shared connection budget.
      const todayPeriod = getCurrentUsageDay()

      // The answers this sweep sets out to collect: the work it reserves below.
      let plannedAnswers = 0
      for (const p of calledProviders) {
        const queriesPerProvider = planExecution
          ? planExecution.unitsByProvider.get(p.adapter.name)?.length ?? 0
          : projectQueries.length
        plannedAnswers += queriesPerProvider
        const providerScope = `${projectId}:${adapterConnectionName(p.adapter)}`
        const limit = p.config.quotaPolicy.maxRequestsPerDay
        const quota = reserveDailyQueryQuota(this.db, { scope: providerScope, period: todayPeriod, count: queriesPerProvider, limit })
        if (!quota.reserved) {
          throw new Error(
            `Daily quota exceeded for ${p.adapter.name}: ${quota.used} queries used today, ` +
            `limit is ${limit}. This run needs ${queriesPerProvider} more.`,
          )
        }
        providerReservations.set(p.adapter.name, { scope: providerScope, period: todayPeriod, reserved: queriesPerProvider })
      }
      // Saved before the first call, so a reader can show progress against it
      // without remembering what was launched.
      this.db.update(runs).set({ plannedAnswers }).where(eq(runs.id, runId)).run()

      // One gate per provider NAME, shared process-wide (see
      // `getSharedProviderExecutionGate`) — not one per run. Two runs for two
      // different projects can be in flight at once, and if both name the
      // same provider they share the same upstream API key and the same
      // real-world rate limit. A gate built fresh per run would give each run
      // its own independent budget against that key, silently multiplying
      // the configured limit by the number of concurrent runs.
      const executionGates = new Map<ProviderName, ProviderExecutionGate>()
      for (const provider of calledProviders) {
        executionGates.set(
          provider.adapter.name,
          getSharedProviderExecutionGate(
            adapterConnectionName(provider.adapter),
            provider.config.quotaPolicy.maxConcurrency,
            provider.config.quotaPolicy.maxRequestsPerMinute,
          ),
        )
      }

      // Track per-provider errors for partial completion
      const providerErrors = new Map<ProviderName, string>()
      const refusals = new Map<ProviderName, string>()
      // Each failure is saved as it happens, so the run detail can show it before the run ends.
      const failureBreaker = new ProviderFailureBreaker(2, failures => {
        try {
          this.db.update(runs).set({ providerFailures: failures }).where(eq(runs.id, runId)).run()
        } catch (err: unknown) {
          log.warn('run.provider-failures-write-failed', { runId, error: describeError(err) })
        }
      })
      let totalSnapshotsInserted = 0

      // Split providers: API providers fan out in parallel, browser providers run sequentially
      const apiProviders = calledProviders.filter(p => !isBrowserProvider(p.adapter.name))
      const browserProviders = calledProviders.filter(p => isBrowserProvider(p.adapter.name))
      const providerKey = (provider: RegisteredProvider): string => provider.adapter.name.trim().toLocaleLowerCase('en')
      // Capture the base registrations before yielding: a later provider may
      // wait for a fanout slot before writing its first submitting batch row.
      // Keep these until finally, including cancellation awaiting an upstream
      // submit; its cancelled database row alone no longer protects the key.
      const batchProviders = new Set<ProviderName>()
      if (planExecution) {
        // Queued dispatch modes stay frozen; an unsupported adapter falls back to sync.
        for (const provider of apiProviders) {
          if (ownValue(existingRun.providerDispatchModes, providerKey(provider)) !== ProviderDispatchModes.batch) continue
          if (adapterSupportsBatch(provider.adapter)) batchProviders.add(provider.adapter.name)
          else log.warn('run.batch-unsupported', { runId, provider: provider.adapter.name })
        }
        const registrations = apiProviders.filter(provider => batchProviders.has(provider.adapter.name))
        if (registrations.length > 0) this.executingBatchRegistrations.set(batchExecution, { runId, registrations })
      }

      const processQueryForProvider = async (
        registeredProvider: RegisteredProvider,
        q: typeof queries.$inferSelect,
        queue?: SweepQueue,
      ): Promise<void> => {
        const { adapter, config } = registeredProvider
        const providerName = adapter.name
        const gate = queue ?? executionGates.get(providerName)
        if (!gate) {
          throw new Error(`Missing execution gate for provider ${providerName}`)
        }

        try {
          await gate.run(async () => {
            if (!queue) this.throwIfRunCancelled(runId)
            const stoppedBy = failureBreaker.stoppedBy(providerName)
            if (stoppedBy !== undefined) {
              log.warn('query.skipped', { runId, provider: providerName, query: q.query, reason: 'provider-failing', error: stoppedBy })
              return
            }
            providerDispatchCounts.set(providerName, (providerDispatchCounts.get(providerName) ?? 0) + 1)

            const callStartedAt = Date.now()
            const raw = await failureBreaker.track(providerName, () => adapter.executeTrackedQuery(
              { query: q.query, canonicalDomains: allDomains, competitorDomains, location: runLocation },
              config,
            ))
            recordCallLatency(callLatencies, providerName, callStartedAt)

            this.throwIfRunCancelled(runId)

            const providerResult = adapter.normalizeResult(raw)
            const rawGroundingSources = providerResult.groundingSources
            const normalized = {
              ...providerResult,
              groundingSources: Array.isArray(rawGroundingSources) ? rawGroundingSources : [],
            }
            let citedUrlCapture: CitedUrlCapture
            try {
              citedUrlCapture = await captureCitedUrls(providerName, rawGroundingSources, raw.evidence ? { directCitedSources: hasDirectCitedUrls(raw.evidence) } : {})
            } catch (err: unknown) {
              citedUrlCapture = {
                citedUrls: [],
                captureStatus: 'failed',
                sourceCount: normalized.groundingSources.length,
                resolvedCount: 0,
                captureVersion: CITED_URL_CAPTURE_VERSION,
              }
              log.warn('query.cited-url-capture-failed', {
                runId,
                provider: providerName,
                query: q.query,
                error: describeError(err),
              })
            }
            this.throwIfRunCancelled(runId)

            log.info('query.result', { runId, provider: providerName, query: q.query, citedDomains: normalized.citedDomains, groundingSources: normalized.groundingSources.map(s => s.uri), matchDomains: allDomains })
            const citationState = determineCitationState(normalized, citationOwnership.domains, citationOwnership.ownedUrlPrefixes, citedUrlCapture.citedUrls)
            const answerMentioned = determineAnswerMentioned(
              normalized.answerText,
              allBrandNames,
              allDomains,
            )
            const overlap = computeCompetitorOverlap(normalized, competitorDomains, competitorAliases)
            const extractedCompetitors = extractRecommendedCompetitors(
              normalized.answerText,
              allDomains,
              normalized.citedDomains,
              competitorDomains,
              allBrandNames,
              competitorAliases,
            )

            const answerLocation = runLocation && isRequestedLocationUnapplied(providerName, raw, normalized.retrievalStatus)
              ? { location: null, requestedContext: runLocation, supportedContext: { status: 'ignored' as const } }
              : { location: runLocation?.label ?? null }

            // Move screenshot to canonical location if present
            let screenshotRelPath: string | null = null
            if (raw.screenshotPath && fs.existsSync(raw.screenshotPath)) {
              const snapshotId = crypto.randomUUID()
              const screenshotDir = path.join(os.homedir(), '.canonry', 'screenshots', runId)
              if (!fs.existsSync(screenshotDir)) fs.mkdirSync(screenshotDir, { recursive: true })
              const destPath = path.join(screenshotDir, `${snapshotId}.png`)
              fs.renameSync(raw.screenshotPath, destPath)
              screenshotRelPath = `${runId}/${snapshotId}.png`

              this.db.insert(querySnapshots).values({
                id: snapshotId,
                runId,
                queryId: q.id,
                queryText: q.query,
                provider: providerName,
                model: raw.model,
                servedModel: raw.servedModel ?? null,
                citationState,
                answerMentioned,
                answerText: normalized.answerText,
                citedDomains: normalized.citedDomains,
                citedUrls: citedUrlCapture.citedUrls,
                captureStatus: citedUrlCapture.captureStatus,
                sourceCount: citedUrlCapture.sourceCount,
                resolvedCount: citedUrlCapture.resolvedCount,
                captureVersion: citedUrlCapture.captureVersion,
                // Retrieval is the adapter's own observation, never inferred
                // from citation counts. Both branches record it so no snapshot
                // can be written unmarked.
                retrievalStatus: normalized.retrievalStatus,
                retrievalContract: raw.retrievalContract,
                competitorOverlap: overlap,
                recommendedCompetitors: extractedCompetitors,
                ...answerLocation,
                screenshotPath: screenshotRelPath,
                rawResponse: JSON.stringify({
                  model: raw.model,
                  servedModel: raw.servedModel ?? null,
                  groundingSources: normalized.groundingSources,
                  searchQueries: normalized.searchQueries,
                  ...(normalized.retrievedSources != null ? { retrievedSources: normalized.retrievedSources } : {}),
                  apiResponse: raw.rawResponse,
                }),
                ...planlessDispatchColumns(registeredProvider, raw),
                answerEvidence: raw.evidence ?? null,
                createdAt: new Date().toISOString(),
              }).run()
            } else {
              this.db.insert(querySnapshots).values({
                id: crypto.randomUUID(),
                runId,
                queryId: q.id,
                queryText: q.query,
                provider: providerName,
                model: raw.model,
                servedModel: raw.servedModel ?? null,
                citationState,
                answerMentioned,
                answerText: normalized.answerText,
                citedDomains: normalized.citedDomains,
                citedUrls: citedUrlCapture.citedUrls,
                captureStatus: citedUrlCapture.captureStatus,
                sourceCount: citedUrlCapture.sourceCount,
                resolvedCount: citedUrlCapture.resolvedCount,
                captureVersion: citedUrlCapture.captureVersion,
                // Retrieval is the adapter's own observation, never inferred
                // from citation counts. Both branches record it so no snapshot
                // can be written unmarked.
                retrievalStatus: normalized.retrievalStatus,
                retrievalContract: raw.retrievalContract,
                competitorOverlap: overlap,
                recommendedCompetitors: extractedCompetitors,
                ...answerLocation,
                rawResponse: JSON.stringify({
                  model: raw.model,
                  servedModel: raw.servedModel ?? null,
                  groundingSources: normalized.groundingSources,
                  searchQueries: normalized.searchQueries,
                  ...(normalized.retrievedSources != null ? { retrievedSources: normalized.retrievedSources } : {}),
                  apiResponse: raw.rawResponse,
                }),
                ...planlessDispatchColumns(registeredProvider, raw),
                answerEvidence: raw.evidence ?? null,
                createdAt: new Date().toISOString(),
              }).run()
            }

            totalSnapshotsInserted++
            log.info('query.citation', { runId, provider: providerName, query: q.query, citationState, answerMentioned })
          })
        } catch (err: unknown) {
          if (err instanceof RunCancelledError) {
            throw err
          }

          const msg = describeError(err)
          if (err instanceof PromptRefusedError) {
            log.warn('query.refused', { runId, provider: providerName, query: q.query, error: msg })
            if (!refusals.has(providerName)) refusals.set(providerName, msg)
            return
          }
          const stack = err instanceof Error ? err.stack : undefined
          log.error('query.failed', { runId, provider: providerName, query: q.query, error: msg, stack })
          if (!providerErrors.has(providerName)) {
            providerErrors.set(providerName, msg)
          }
        }
      }

      const slotContext: PlanSlotContext = {
        ...recording,
        executionGates,
        providerDispatchCounts,
        providerErrors,
        refusals,
        breaker: failureBreaker,
        callLatencies,
        onInserted: () => { totalSnapshotsInserted++ },
      }
      const runApiSlots = <T>(
        provider: RegisteredProvider,
        items: readonly T[],
        worker: (item: T, queue: SweepQueue) => Promise<void>,
      ) => {
        const name = provider.adapter.name
        const gate = executionGates.get(name)
        if (!gate) throw new Error(`Missing execution gate for provider ${name}`)
        return runSweepSlots(items, worker, gate, execution.signal,
          () => this.throwIfRunCancelled(runId),
          () => failureBreaker.stoppedBy(name) !== undefined,
        )
      }

      // A simple run resolves its inputs at dispatch, unlike a plan-aware run
      // whose manifest is already immutable. Persist this exact resolved
      // input set after quota succeeds but before even one adapter can start.
      // This is deliberately sidecar-only: it neither alters plan execution
      // nor makes stored capture data an input to the legacy execution path.
      if (
        existingRun.kind === RunKinds['answer-visibility']
        && existingRun.trigger !== RunTriggers.probe
        && existingRun.measurementPlanVersionId === null
      ) {
        const definition = buildSimpleMeasurementDefinition({
          capturedAt: new Date().toISOString(),
          identity: {
            displayName: project.displayName,
            aliases: project.aliases,
            canonicalDomain: project.canonicalDomain,
            ownedDomains: project.ownedDomains,
            // Sentiment-only. The builder drops a stale entry instead of failing dispatch.
            qualifiedAliases: project.qualifiedAliases,
          },
          country: project.country,
          language: project.language,
          location: runLocation ?? null,
          engines: activeProviders.map(({ adapter, config }) => ({
            provider: adapter.name,
            requestedModel: config.model ?? null,
          })),
          // Freeze the exact identity we actually dispatched with (domain label
          // plus curated and auto-detected aliases, minus blocked names) so
          // later reporting never borrows renamed or newly added competitors,
          // or later alias edits or detections, from live project state. A
          // competitor with no alias of either kind freezes exactly as it did
          // before aliases existed, so its definition checksum is unchanged;
          // an auto-detected name moves the checksum only for runs dispatched
          // after it was applied.
          competitors: projectCompetitors.map(competitor => {
            const label = competitorLabelFromDomain(competitor.domain)
            const named = competitorIdentityAliases(competitor)
              .filter(alias => alias.toLowerCase() !== label.toLowerCase())
            return { domain: competitor.domain, label, aliases: [label, ...named] }
          }),
          queries: projectQueries.map(query => ({
            queryId: query.id,
            queryText: query.query,
            provenance: query.provenance ?? null,
          })),
        })
        captureSimpleMeasurementDefinition(this.db, { projectId, runId, definition })
      }

      providerCallStart = Date.now()
      if (planExecution) {
        // The manifest decides who runs what. A provider it does not list is
        // not part of this run's expectation, and a provider it lists but the
        // registry cannot serve simply leaves its slots unexecuted — visible
        // as executed below expected rather than silently swapped for another.
        const plan = planExecution
        const unitsFor = (provider: RegisteredProvider): PlanExecutionUnit[] =>
          plan.unitsByProvider.get(providerKey(provider)) ?? []
        log.info('run.plan-dispatch', {
          runId,
          expectedSlots: plan.manifest.expectedSlots.length,
          executionNodes: plan.nodeCount,
          providers: [...plan.unitsByProvider.keys()],
          batchProviders: [...batchProviders],
        })
        const submission: BatchSubmissionContext = {
          runId,
          projectId,
          recording,
          reservations: providerReservations,
          providerDispatchCounts,
          batchRowIds,
        }
        await runWithConcurrency(apiProviders, resolveProviderFanout(), async (registeredProvider) => {
          execution.signal.throwIfAborted()
          // A batch provider hands its slots to the provider's batch API. Only
          // the slots a batch cannot carry come back to be answered here, and
          // they run concurrently with every sync provider, exactly as today.
          let units: PlanExecutionUnit[]
          if (batchProviders.has(registeredProvider.adapter.name)) {
            // A sibling can abort the sweep while this submit is still awaiting
            // its provider. Keep its registration until late cancellation ends.
            const submitExecution = Symbol(runId)
            this.executingBatchRegistrations.set(submitExecution, { runId, registrations: [registeredProvider] })
            try {
              units = await this.submitPlanBatches(submission, registeredProvider, unitsFor(registeredProvider))
            } finally {
              this.executingBatchRegistrations.delete(submitExecution)
            }
          } else units = unitsFor(registeredProvider)
          await runApiSlots(registeredProvider, units, (unit, queue) =>
            this.executePlanSlot(slotContext, registeredProvider, unit, queue))
        })
        for (const registeredProvider of browserProviders) {
          for (const unit of unitsFor(registeredProvider)) {
            await this.executePlanSlot(slotContext, registeredProvider, unit)
          }
        }
      } else {
        await runWithConcurrency(apiProviders, resolveProviderFanout(), registeredProvider =>
          runApiSlots(registeredProvider, projectQueries, (q, queue) =>
            processQueryForProvider(registeredProvider, q, queue)))

        // Browser providers still run query-by-query to preserve tab reuse semantics.
        for (const registeredProvider of browserProviders) {
          for (const q of projectQueries) {
            await processQueryForProvider(registeredProvider, q)
          }
        }
      }
      providerCallEnd = Date.now()
      addRefusals(providerErrors, refusals)
      // Every sync answer is stored. Before the run is finalized or handed to
      // the batch poller, bring its answer fields to the identity saved last.
      this.reconcileRunAnswerFields(recording, projectId)

      this.throwIfRunCancelled(runId)

      // An expected slot that never ran is not a success. A provider the
      // manifest lists but the registry could not serve dispatches nothing and
      // raises no error, so without this a run could report "completed" having
      // measured half of what it promised.
      if (planExecution) {
        for (const [provider, units] of planExecution.unitsByProvider) {
          const providerName = provider as ProviderName
          const dispatched = providerDispatchCounts.get(providerName) ?? 0
          // A skipped provider's slots stay missing on purpose; its skip says why.
          if (dispatched >= units.length || providerErrors.has(providerName) || Object.hasOwn(skipped, providerName)) continue
          providerErrors.set(
            providerName,
            planIneligibleProviders.has(providerName)
              ? `${provider} does not run visibility sweeps, so ${units.length - dispatched} expected measurement(s) did not run.`
              : `No ${provider} provider was available to this worker, so ${units.length - dispatched} expected measurement(s) did not run.`,
          )
        }
      }
      const planShortfall = planExecution
        ? Math.max(0, planExecution.manifest.expectedSlots.length - totalSnapshotsInserted)
        : 0

      // A run with a provider batch completes from what the database holds
      // once every batch is settled, never from this sweep's own count: a
      // batch answer is recorded by ingest, possibly before this line runs.
      if (batchRowIds.length > 0) {
        this.handOffBatchRun({
          runId,
          projectId,
          providerErrors,
          quota: { dispatched: providerDispatchCounts, reservations: providerReservations },
          releaseExecution,
          callLatencies,
        })
        return
      }

      const finalized = this.finalizeRun({
        runId,
        projectId,
        kind: existingRun.kind,
        inserted: totalSnapshotsInserted,
        providerErrors,
        planShortfall,
        skippedProviders: skipped,
        executionContext,
        startTime,
        phases: buildPhases({ startTime, providerCallStart, providerCallEnd }),
        quota: { dispatched: providerDispatchCounts, reservations: providerReservations },
        callLatencies,
      })
      // A cancel that lands after the check above leaves the run cancelled
      // rather than overwritten, and this execution reports it as the
      // cancellation it is.
      if (!finalized && this.isRunCancelled(runId)) throw new RunCancelledError(runId)
    } catch (err: unknown) {
      execution.abort(new RunCancelledError(runId))
      // A cancelled or failed sweep keeps the answers it stored.
      if (recording) this.reconcileRunAnswerFields(recording, projectId)
      const executionContext: RunExecutionContext = {
        providerCount: activeProviders.length,
        providers: activeProviders.map(provider => provider.adapter.name),
        queryCount: planExecution?.nodeCount ?? projectQueries.length,
        ...(runLocation ? { location: runLocation.label } : {}),
        ...(runTrigger ? { trigger: runTrigger } : {}),
        ...(canonicalDomain ? { canonicalDomain } : {}),
      }

      if (err instanceof RunCancelledError || this.isRunCancelled(runId)) {
        this.flushProviderUsage(providerDispatchCounts, providerReservations)
        const cancelled = this.markBatchesCancelled(batchRowIds, 'Cancelled with its run.')
        this.handleCancelledRun(runId, projectId, startTime, executionContext, callLatencies)
        await this.cancelAtProvider(cancelled)
        return
      }

      // Mark run as failed. Only a run this executor was actually running: a
      // stray dispatch of a finished run (partial, completed) throws before it
      // does any work, and must not overwrite that run's real outcome.
      const errorMessage = describeError(err)
      this.db
        .update(runs)
        .set({
          status: 'failed',
          finishedAt: new Date().toISOString(),
          error: errorMessage,
        })
        .where(and(eq(runs.id, runId), inArray(runs.status, ['queued', 'running'])))
        .run()

      this.flushProviderUsage(providerDispatchCounts, providerReservations)
      // A failed run must not be left with a batch still working for it:
      // cancelled here so nothing ingests into it, and stopped at the provider
      // (best effort) once the failure is reported.
      const abandoned = this.markBatchesCancelled(batchRowIds, `Cancelled because the run failed: ${errorMessage}`)

      // Distinguish config-validation aborts (no providers configured, project
      // missing, quota exceeded) from real runtime failures. The former never
      // reach any provider work, so reporting them as `run.completed` with
      // status=failed conflates "user has no providers" with "audit failed."
      // Emit `run.aborted` with a reason instead — the run is still marked
      // failed in the DB above so the user sees it, but the telemetry stream
      // stays clean for monitoring real audit failures.
      const abortReason = classifyRunAbortReason(err, errorMessage)
      const phases = buildPhases({ startTime, providerCallStart, providerCallEnd })
      if (abortReason) {
        const domainHash = hashDomain(executionContext.canonicalDomain ?? null)
        trackEvent('run.aborted', {
          reason: abortReason,
          providerCount: executionContext.providerCount,
          providers: [...new Set(executionContext.providers.map(telemetryConnectionName))],
          queryCount: executionContext.queryCount,
          durationMs: Date.now() - startTime,
          ...(executionContext.trigger ? { trigger: executionContext.trigger } : {}),
          ...(domainHash ? { domainHash } : {}),
          ...(phases ? { phases } : {}),
          ...(executionContext.location ? { location: executionContext.location } : {}),
        })
      } else {
        // Not a provider failure (those are caught per query and finalize the
        // run normally): an exception escaped the runner itself. `INTERNAL`
        // keeps it apart from provider text that matched no pattern, and the
        // class name and site say where to look without sending the message.
        const sampling = failureStreakSampling('failed', this.priorFailureStreak(projectId, runId), runId)
        if (sampling.report) {
          trackEvent(
            'run.completed',
            {
              ...buildRunCompletedProps({
                status: 'failed',
                providerCount: executionContext.providerCount,
                providers: executionContext.providers,
                queryCount: executionContext.queryCount,
                startTime,
                trigger: executionContext.trigger,
                canonicalDomain: executionContext.canonicalDomain,
                phases,
                location: executionContext.location,
                answers: this.runAnswerUsage(runId),
                callLatencies,
                allowedModels: this.telemetryModelAllowlist(),
              }),
              ...describeRunFailure(err, runFailureSite(providerCallStart, providerCallEnd)),
              ...sampling.props,
            },
            { errorCode: 'INTERNAL' },
          )
        }
      }

      // Notify on failure too
      if (this.onRunCompleted) {
        this.onRunCompleted(runId, projectId).catch((notifErr: unknown) => {
          log.error('notification.callback-failed', { runId, error: describeError(notifErr) })
        })
      }
      await this.cancelAtProvider(abandoned)
    } finally {
      this.executingBatchRegistrations.delete(batchExecution)
      releaseExecution()
    }
  }

  /**
   * Move a running run to its terminal status, exactly once.
   *
   * The status write is a compare-and-set on `running`. Only the call that
   * wins it emits `run.completed` (and `activation.completed`), counts the
   * run, and hands it to the post-run pipeline. A run that is no longer
   * running (cancelled, or finished by another attempt) keeps its row as it
   * is and nothing is reported for it here, so a late or repeated attempt is
   * harmless.
   *
   * Quota sits outside that exclusivity on purpose. A reservation belongs to
   * the execution that made it: each `executeRun` and each fill keeps its own
   * map, and no path ever shares one. `flushProviderUsage` empties the map it
   * releases, so the same reservation can never be released twice; and a
   * losing attempt must still give back its own unsent capacity, because no
   * other path knows it exists and it would stay counted for the rest of the
   * day. A reservation that outlives the execution that made it, and so could
   * be seen by two finalizers, does not belong in `quota`: release it from
   * wherever it is stored, under a guard of its own.
   *
   * Returns whether this call finalized the run.
   */
  finalizeRun(input: RunFinalization): boolean {
    const { runId, providerErrors } = input
    const outcome = runOutcome(input.inserted, providerErrors, input.planShortfall, input.skippedProviders ?? {})
    const finishedAt = new Date().toISOString()
    // The sentiment completion receipt commits with the winning status write,
    // so a completed sweep gets exactly one and a losing attempt none.
    const won = this.db.transaction((tx) => {
      const changed = tx
        .update(runs)
        .set({
          status: outcome.status,
          finishedAt,
          ...(outcome.error !== null ? { error: outcome.error } : {}),
        })
        .where(and(eq(runs.id, runId), eq(runs.status, RunStatuses.running)))
        .run()
        .changes === 1
      if (changed) recordSentimentCompletion(tx, { projectId: input.projectId, runId, completionKey: 'initial', completedAt: finishedAt })
      return changed
    })

    if (input.quota) this.flushProviderUsage(input.quota.dispatched, input.quota.reservations)

    if (!won) {
      const current = this.db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId)).get()
      log.info('run.finalize-skipped', { runId, status: current?.status ?? null })
      return false
    }

    this.reportFinalizedRun(input, outcome.status)
    return true
  }

  /**
   * Everything that happens once, and only for the call that moved the run to
   * its terminal status: telemetry, activation, the run counter and the
   * post-run pipeline.
   */
  private reportFinalizedRun(input: Omit<RunFinalization, 'planShortfall' | 'quota'>, finalStatus: FinalRunStatus): void {
    const { runId, projectId, executionContext } = input
    const skippedProviders = input.skippedProviders ?? {}
    const providerErrors = calledProviderErrors(input.providerErrors, skippedProviders)
    // Track run completion telemetry. When providers actually ran but some
    // failed, emit an `errorCode` so dashboards can break down real failures
    // by category (auth, rate-limit, network, parse, …) instead of lumping
    // them all into "failed." A skipped provider counts with its account code.
    const failureCode = classifyProviderErrors(providerErrors, skippedProviders)
    const sampling = failureStreakSampling(finalStatus, this.priorFailureStreak(projectId, runId), runId)
    if (sampling.report) {
      trackEvent(
        'run.completed',
        {
          ...buildRunCompletedProps({
            status: finalStatus,
            providerCount: executionContext.providerCount,
            providers: executionContext.providers,
            queryCount: executionContext.queryCount,
            startTime: input.startTime,
            trigger: executionContext.trigger,
            canonicalDomain: executionContext.canonicalDomain,
            phases: input.phases,
            location: executionContext.location,
            answers: this.runAnswerUsage(runId),
            callLatencies: input.callLatencies,
            allowedModels: this.telemetryModelAllowlist(),
          }),
          ...buildProviderOutcomeProps(executionContext.providers, providerErrors, Object.keys(skippedProviders)),
          ...sampling.props,
        },
        failureCode ? { errorCode: failureCode } : undefined,
      )
    }

    // Activation is a non-empty first answer-visibility result, not merely a
    // run row reaching "completed". This excludes probes, zero-query runs,
    // and later routine sweeps so the funnel has one durable success event.
    if (
      input.kind === RunKinds['answer-visibility']
      && executionContext.trigger !== RunTriggers.probe
      && input.inserted > 0
      && !this.hasPriorActivation(projectId, runId)
    ) {
      trackEvent('activation.completed', {
        flowVersion: ONBOARDING_FLOW_VERSION,
        kind: 'answer_visibility',
        status: finalStatus,
        providerCountBucket: bucketOnboardingCount(executionContext.providerCount),
        queryCountBucket: bucketOnboardingCount(executionContext.queryCount),
        snapshotCountBucket: bucketOnboardingCount(input.inserted),
      })
      try {
        this.onFirstActivation?.()
      } catch {
        // A celebration must never fail a run.
      }
    }

    this.incrementUsage(projectId, 'runs', 1)

    // Notify after run completion
    if (this.onRunCompleted) {
      this.onRunCompleted(runId, projectId).catch((err: unknown) => {
        log.error('notification.callback-failed', { runId, error: describeError(err) })
      })
    }
  }

  /**
   * Hand a run whose provider batches are still out to the batch poller.
   *
   * The sync providers' errors are persisted first: they are the marker that
   * the sweep is done (non-null, `{}` when there were none), and they must
   * survive a restart because only the finalizer, later, folds them into the
   * run's error. Then only this sweep's own reservation is settled: what went
   * into a batch stays reserved on the batch row until ingest knows what the
   * provider billed. The run stays `running` and nothing is reported here.
   *
   * If every batch already settled (the provider was quick, or every submit
   * failed), the run finalizes now, from the database.
   */
  private handOffBatchRun(input: {
    runId: string
    projectId: string
    providerErrors: ReadonlyMap<ProviderName, string>
    quota: RunQuotaReservations
    releaseExecution: () => void
    callLatencies: ReadonlyMap<ProviderName, readonly number[]>
  }): void {
    const { runId, projectId } = input
    const handedOff = this.db.update(runs)
      .set({ pendingProviderErrors: Object.fromEntries(input.providerErrors) })
      .where(and(eq(runs.id, runId), eq(runs.status, RunStatuses.running)))
      .run()
      .changes === 1
    this.flushProviderUsage(input.quota.dispatched, input.quota.reservations)
    if (!handedOff) {
      // A cancel landed during the sweep: report it as the cancellation it is.
      if (this.isRunCancelled(runId)) throw new RunCancelledError(runId)
      log.warn('run.handoff-skipped', { runId })
      return
    }
    // The finalizer reports the sweep's sync latencies; a restart loses them.
    if (input.callLatencies.size > 0) this.handedOffCallLatencies.set(runId, input.callLatencies)
    // From here the poller owns the outcome, so the sweep lets go of the run
    // before asking whether it can already finalize.
    input.releaseExecution()
    log.info('run.batch-handoff', { runId, syncErrors: input.providerErrors.size })
    this.finalizeBatchRun(runId, projectId)
  }

  /**
   * Finalize a run that dispatched provider batches, from the database.
   *
   * Only once the sweep handed it off (`pending_provider_errors` is non-null),
   * no batch of it is submitting, submitted or ended, and no `executeRun` in
   * this process still holds it. Its status comes from the slots recorded
   * against its manifest, the sync errors the sweep persisted, and what the
   * batches left unanswered; the marker is cleared by the same compare-and-set
   * that moves it off `running`, so only one caller ever reports it.
   *
   * Returns whether this call finalized the run.
   */
  finalizeBatchRun(runId: string, projectId: string): boolean {
    if (this.isExecuting(runId)) return false
    const finishedAt = new Date().toISOString()
    const decided = this.db.transaction((tx) => {
      const txDb = tx as unknown as DatabaseClient
      const run = txDb.select({
        kind: runs.kind,
        status: runs.status,
        pendingProviderErrors: runs.pendingProviderErrors,
        skippedProviders: runs.skippedProviders,
      })
        .from(runs).where(and(eq(runs.id, runId), eq(runs.projectId, projectId))).get()
      if (!run || run.status !== RunStatuses.running || run.pendingProviderErrors === null) return null
      const holding = txDb.select({ id: providerBatches.id }).from(providerBatches)
        .where(and(eq(providerBatches.runId, runId), inArray(providerBatches.status, RUN_HOLDING_BATCH_STATUSES)))
        .limit(1).get()
      if (holding) return null

      const state = measurementRunSlotState(txDb, runId)
      const inserted = txDb.select({ value: count() }).from(querySnapshots).where(eq(querySnapshots.runId, runId)).get()?.value ?? 0
      const providerErrors = this.batchRunProviderErrors(txDb, runId, run.pendingProviderErrors, state.missing)
      const skippedProviders: SkippedProviders = run.skippedProviders ?? {}
      // An unreadable manifest cannot vouch for a single slot.
      const shortfall = state.missing.length + (state.readable ? 0 : 1)
      const outcome = runOutcome(inserted, providerErrors, shortfall, skippedProviders)
      const won = txDb.update(runs)
        .set({
          status: outcome.status,
          finishedAt,
          pendingProviderErrors: null,
          ...(outcome.error !== null ? { error: outcome.error } : {}),
        })
        .where(and(eq(runs.id, runId), eq(runs.status, RunStatuses.running), isNotNull(runs.pendingProviderErrors)))
        .run()
        .changes === 1
      if (!won) return null
      recordSentimentCompletion(tx, { projectId, runId, completionKey: 'initial', completedAt: finishedAt })
      return { kind: run.kind, inserted, providerErrors, skippedProviders, status: outcome.status }
    })
    if (!decided) return false

    const telemetry = this.batchRunTelemetry(runId, projectId)
    const callLatencies = this.takeHandedOffCallLatencies(runId)
    log.info('run.batch-finalized', { runId, status: decided.status, inserted: decided.inserted })
    this.reportFinalizedRun({
      runId,
      projectId,
      kind: decided.kind,
      inserted: decided.inserted,
      providerErrors: decided.providerErrors,
      skippedProviders: decided.skippedProviders,
      executionContext: telemetry.executionContext,
      startTime: telemetry.startTime,
      // The sweep's phase split does not survive the wait (or a restart);
      // `durationMs` spans from the run's start to this finalization.
      phases: undefined,
      callLatencies,
    }, decided.status)
    return true
  }

  /**
   * Every provider that left a slot of a batch run unanswered, with one reason
   * each: what the sweep persisted first (sync errors, including a sync
   * fallback's), then what each batch left behind, then a plain count for a
   * gap nothing else explains, so no missing slot goes unnamed.
   */
  private batchRunProviderErrors(
    db: DatabaseClient,
    runId: string,
    pending: Record<string, string>,
    missing: ReadonlyArray<{ provider: string }>,
  ): Map<ProviderName, string> {
    const errors = new Map<ProviderName, string>(Object.entries(pending))
    const add = (provider: string, message: string): void => {
      if (!errors.has(provider)) errors.set(provider, message)
    }
    const batches = db.select().from(providerBatches).where(eq(providerBatches.runId, runId))
      .orderBy(asc(providerBatches.createdAt), asc(providerBatches.id)).all()
    for (const batch of batches) {
      switch (batch.status) {
        case ProviderBatchStatuses.unknown:
        case ProviderBatchStatuses.cancelled:
          if (batch.error) add(batch.provider, batch.error)
          break
        case ProviderBatchStatuses.ingested: {
          const unrecorded = db.select({ outcome: providerBatchRequests.outcome, error: providerBatchRequests.error })
            .from(providerBatchRequests)
            .where(and(eq(providerBatchRequests.batchId, batch.id), inArray(providerBatchRequests.outcome, [...UNRECORDED_OUTCOMES])))
            .orderBy(asc(providerBatchRequests.executionId))
            .all()
          const first = unrecorded.at(0)
          if (first) {
            add(batch.provider, `Batch answers not recorded: ${unrecorded.length} of ${batch.requestCount}. First: ${first.error ?? first.outcome}`)
          }
          break
        }
        // A refused batch fell back to sync, whose errors are already pending;
        // the other statuses never reach a finalizer.
        case ProviderBatchStatuses.failed:
        case ProviderBatchStatuses.submitting:
        case ProviderBatchStatuses.submitted:
        case ProviderBatchStatuses.ended:
          break
      }
    }
    const gaps = new Map<string, number>()
    for (const slot of missing) gaps.set(slot.provider, (gaps.get(slot.provider) ?? 0) + 1)
    for (const [provider, gap] of gaps) add(provider, `Expected measurements not run yet: ${gap}.`)
    return errors
  }

  /**
   * The telemetry context of a run finalized away from its sweep, rebuilt from
   * the rows the sweep read: the manifest's providers this instance serves,
   * its execution nodes, and the run's own start.
   */
  private batchRunTelemetry(runId: string, projectId: string): { executionContext: RunExecutionContext; startTime: number } {
    const run = this.db.select({
      trigger: runs.trigger,
      location: runs.location,
      startedAt: runs.startedAt,
      createdAt: runs.createdAt,
      manifest: runs.measurementManifest,
    }).from(runs).where(eq(runs.id, runId)).get()
    const project = this.db.select({ canonicalDomain: projects.canonicalDomain }).from(projects).where(eq(projects.id, projectId)).get()
    const providers = new Set<string>()
    const nodes = new Set<string>()
    try {
      for (const slot of run?.manifest ? parseMeasurementRunManifestV1(run.manifest).expectedSlots : []) {
        if (this.registry.get(slot.provider)) providers.add(slot.provider)
        nodes.add(slot.executionId)
      }
    } catch {
      // Telemetry only: an unreadable manifest reports no providers.
    }
    const started = Date.parse(run?.startedAt ?? run?.createdAt ?? '')
    return {
      startTime: Number.isFinite(started) ? started : Date.now(),
      executionContext: {
        providerCount: providers.size,
        providers: [...providers],
        queryCount: nodes.size,
        ...(run?.location ? { location: run.location } : {}),
        ...(run?.trigger ? { trigger: run.trigger } : {}),
        ...(project?.canonicalDomain ? { canonicalDomain: project.canonicalDomain } : {}),
      },
    }
  }

  /**
   * Submit one batch provider's slots of a plan sweep. Returns the slots that
   * must be answered sync instead: those a batch cannot carry, and those of a
   * batch the provider definitely refused.
   *
   * Slots are grouped by the model they are sent as, the frozen id resolved
   * through the provider's retired-id aliases (a batch line carries its own
   * model, but a batch row records one), and each group is split to the
   * provider's hard limits and the operator's `maxRequestsPerBatch`.
   */
  private async submitPlanBatches(
    ctx: BatchSubmissionContext,
    registered: RegisteredProvider,
    units: readonly PlanExecutionUnit[],
  ): Promise<PlanExecutionUnit[]> {
    const { adapter, config } = registered
    const capability = adapter.batch
    if (!capability || !adapter.buildTrackedQueryRequest) return [...units]
    const providerName = adapter.name
    const syncUnits: PlanExecutionUnit[] = []
    const linesByModel = new Map<string, BatchLine[]>()
    for (const unit of units) {
      // Eligibility froze a model onto every slot; a slot without one could
      // never be filled with the same model, so it is answered now instead.
      const requestedModel = unit.requestedModel
      if (!requestedModel) {
        syncUnits.push(unit)
        continue
      }
      // Asked for as the sync call asks: a retired id frozen on an immutable
      // revision is sent as the id that answers now.
      const model = resolveProviderModel(providerName, requestedModel)
      let request: TrackedQueryRequest
      try {
        request = adapter.buildTrackedQueryRequest({
          query: unit.queryText,
          canonicalDomains: ctx.recording.allDomains,
          competitorDomains: ctx.recording.competitorsFor(unit.executionId).domains,
          location: unit.context ?? undefined,
        }, { ...config, model })
      } catch (err: unknown) {
        // The sync call builds the same request, so it reports this failure
        // as the provider's error for the slot.
        log.warn('batch.build-failed', { runId: ctx.runId, provider: providerName, executionId: unit.executionId, error: describeError(err) })
        syncUnits.push(unit)
        continue
      }
      const customId = crypto.randomUUID().replace(/-/g, '')
      const lines = linesByModel.get(model) ?? []
      lines.push({ unit, requestedModel, customId, request, bytes: Buffer.byteLength(JSON.stringify({ custom_id: customId, params: request.body })) })
      linesByModel.set(model, lines)
    }

    const maxRequests = Math.min(capability.maxRequestsPerBatch, config.batch?.maxRequestsPerBatch ?? Number.POSITIVE_INFINITY)
    for (const [model, lines] of linesByModel) {
      const { chunks, oversized } = chunkBatchLines(lines, maxRequests, capability.maxBytesPerBatch)
      if (oversized.length > 0) {
        log.warn('batch.line-too-large', { runId: ctx.runId, provider: providerName, model, count: oversized.length, maxBytes: capability.maxBytesPerBatch })
        syncUnits.push(...oversized.map(line => line.unit))
      }
      for (const chunk of chunks) {
        syncUnits.push(...await this.submitProviderBatch(ctx, registered, model, chunk))
      }
    }
    return syncUnits
  }

  /**
   * Submit one batch, at most once.
   *
   * The row and its ledger are written `submitting` in one transaction BEFORE
   * the call, so a crash in between leaves a batch whose outcome is unknown
   * rather than one nobody knows about. A definite refusal hands the slots
   * back to be answered sync (nothing was created); any other failure may have
   * created the batch, so the row becomes `unknown` and is never resubmitted.
   */
  private async submitProviderBatch(
    ctx: BatchSubmissionContext,
    registered: RegisteredProvider,
    model: string,
    lines: readonly BatchLine[],
  ): Promise<PlanExecutionUnit[]> {
    this.throwIfRunCancelled(ctx.runId)
    const { adapter, config } = registered
    const capability = adapter.batch
    const providerName = adapter.name
    const reservation = ctx.reservations.get(providerName)
    if (!capability || !reservation) throw new Error(`Provider ${providerName} cannot submit a batch for run ${ctx.runId}`)
    const deadlineMs = (config.batch?.deadlineHours ?? capability.defaultDeadlineHours) * HOUR_MS
    const created = new Date()
    const rowId = crypto.randomUUID()
    const ledger = lines.map(line => ({
      id: line.customId,
      batchId: rowId,
      executionId: line.unit.executionId,
      queryId: line.unit.queryId,
      queryText: line.unit.queryText,
      requestedModel: line.requestedModel,
      requestedContext: line.unit.context,
    }))
    try {
      this.db.transaction((tx) => {
        tx.insert(providerBatches).values({
          id: rowId,
          projectId: ctx.projectId,
          runId: ctx.runId,
          provider: providerName,
          model,
          status: ProviderBatchStatuses.submitting,
          requestCount: lines.length,
          quotaScope: reservation.scope,
          quotaPeriod: reservation.period,
          quotaReserved: lines.length,
          // Provisional: the deadline runs from acceptance and is rewritten then.
          deadlineAt: new Date(created.getTime() + deadlineMs).toISOString(),
          createdAt: created.toISOString(),
          updatedAt: created.toISOString(),
        }).run()
        // Sliced so no one statement binds past SQLite's variable limit; the
        // transaction still commits the row and its whole ledger together.
        for (let start = 0; start < ledger.length; start += LEDGER_INSERT_ROWS) {
          tx.insert(providerBatchRequests).values(ledger.slice(start, start + LEDGER_INSERT_ROWS)).run()
        }
      })
    } catch (err: unknown) {
      // The row and its ledger rolled back and nothing reached the provider,
      // so these slots are answered sync like a refused batch's.
      log.warn('batch.ledger-failed', { runId: ctx.runId, provider: providerName, requests: lines.length, error: describeError(err) })
      return lines.map(line => line.unit)
    }
    ctx.batchRowIds.push(rowId)
    // Counted as sent before the call: a sweep that aborts while this submit
    // is in flight settles its reservation then, and must keep what a batch
    // the provider may still create carries.
    this.countDispatched(ctx.providerDispatchCounts, providerName, lines.length)

    let result: ProviderBatchSubmitResult
    try {
      result = await capability.submit(lines.map(line => ({ customId: line.customId, request: line.request })), { ...config, model })
    } catch (err: unknown) {
      const message = describeError(err)
      const at = new Date().toISOString()
      if (err instanceof ProviderBatchSubmitError && err.definite) {
        // Nothing was created, so the row's reservation is handed back: to a
        // live sweep, which spends it answering the same slots sync, or, when
        // the sweep aborted and settled meanwhile, to the day's quota.
        const sweepLive = ctx.reservations.has(providerName)
        this.db.transaction((tx) => {
          const txDb = tx as unknown as DatabaseClient
          txDb.update(providerBatches)
            .set({ status: ProviderBatchStatuses.failed, error: message, updatedAt: at })
            .where(and(eq(providerBatches.id, rowId), eq(providerBatches.status, ProviderBatchStatuses.submitting)))
            .run()
          // Also on a row cancelled with its run meanwhile, which keeps that status.
          txDb.update(providerBatches).set({ quotaReleased: lines.length, updatedAt: at }).where(eq(providerBatches.id, rowId)).run()
          if (!sweepLive) releaseDailyQueryQuota(txDb, { scope: reservation.scope, period: reservation.period, count: lines.length })
        })
        log.warn('batch.submit-refused', { runId: ctx.runId, provider: providerName, batchId: rowId, requests: lines.length, error: message })
        // A run that is over answers nothing more.
        if (!sweepLive) return []
        this.countDispatched(ctx.providerDispatchCounts, providerName, -lines.length)
        return lines.map(line => line.unit)
      }
      // The provider may have created (and will bill) it: its lines stay
      // counted as sent, and its slots missing rather than risk paying twice.
      this.db.update(providerBatches)
        .set({
          status: ProviderBatchStatuses.unknown,
          error: `The provider batch of ${lines.length} answer(s) may or may not have been created, so it was not resubmitted and its answers were not recorded: ${message}`,
          updatedAt: at,
        })
        .where(and(eq(providerBatches.id, rowId), eq(providerBatches.status, ProviderBatchStatuses.submitting)))
        .run()
      log.error('batch.submit-unknown', { runId: ctx.runId, provider: providerName, batchId: rowId, requests: lines.length, error: message })
      return []
    }

    const submitted = new Date()
    const accepted = this.db.update(providerBatches)
      .set({
        status: ProviderBatchStatuses.submitted,
        providerBatchId: result.providerBatchId,
        submittedAt: submitted.toISOString(),
        deadlineAt: new Date(submitted.getTime() + deadlineMs).toISOString(),
        updatedAt: submitted.toISOString(),
      })
      .where(and(eq(providerBatches.id, rowId), eq(providerBatches.status, ProviderBatchStatuses.submitting)))
      .run()
      .changes === 1
    if (!accepted) {
      // The run was cancelled or failed while the submit was in flight, and
      // the row was cancelled with it. Keep the provider's id for the record
      // and stop the batch it just created.
      this.db.update(providerBatches)
        .set({ providerBatchId: result.providerBatchId, updatedAt: submitted.toISOString() })
        .where(eq(providerBatches.id, rowId))
        .run()
      await this.cancelAtProvider([{ id: rowId, provider: providerName, providerBatchId: result.providerBatchId }])
      return []
    }
    log.info('batch.submitted', { runId: ctx.runId, provider: providerName, batchId: rowId, providerBatchId: result.providerBatchId, model, requests: lines.length })
    return []
  }

  private countDispatched(counts: Map<ProviderName, number>, providerName: ProviderName, sent: number): void {
    counts.set(providerName, (counts.get(providerName) ?? 0) + sent)
  }

  /**
   * Cancel batches whose run no longer wants them: mark them `cancelled` at
   * once (so nothing ingests them), then ask the provider to stop, best
   * effort. What the provider had already processed may still be billed, so
   * their reservation is kept. Returns how many were cancelled.
   */
  async abandonProviderBatches(batchIds: readonly string[], reason: string): Promise<number> {
    const marked = this.markBatchesCancelled(batchIds, reason)
    await this.cancelAtProvider(marked)
    return marked.length
  }

  private markBatchesCancelled(batchIds: readonly string[], reason: string): Array<{ id: string; provider: string; providerBatchId: string | null }> {
    if (batchIds.length === 0) return []
    const now = new Date().toISOString()
    const rows = this.db.select().from(providerBatches)
      .where(and(inArray(providerBatches.id, [...batchIds]), inArray(providerBatches.status, RUN_HOLDING_BATCH_STATUSES)))
      .all()
    const marked: Array<{ id: string; provider: string; providerBatchId: string | null }> = []
    for (const row of rows) {
      const changed = this.db.transaction((tx) => {
        const txDb = tx as unknown as DatabaseClient
        const moved = txDb.update(providerBatches)
          .set({ status: ProviderBatchStatuses.cancelled, error: reason, cancelRequestedAt: row.cancelRequestedAt ?? now, updatedAt: now })
          .where(and(eq(providerBatches.id, row.id), eq(providerBatches.status, row.status)))
          .run()
          .changes === 1
        // An ended batch may be cancelled mid-ingest: it reports what it had
        // recorded. Only its counts change; its reservation stays as it is.
        if (moved && row.status === ProviderBatchStatuses.ended) {
          const tally = tallyBatchLedger(txDb, row.id)
          txDb.update(providerBatches)
            .set({ ingestedCount: tally.ingestedCount, recordedCount: tally.recordedCount })
            .where(eq(providerBatches.id, row.id))
            .run()
        }
        return moved
      })
      if (changed) marked.push({ id: row.id, provider: row.provider, providerBatchId: row.providerBatchId })
    }
    return marked
  }

  private async cancelAtProvider(rows: ReadonlyArray<{ id: string; provider: string; providerBatchId: string | null }>): Promise<void> {
    // The rows are already cancelled, so reload can replace the registry while
    // an earlier cancellation awaits the provider. Capture every key up front.
    const registrations = rows.map(row => ({ row, registered: this.registry.get(row.provider) }))
    for (const { row, registered } of registrations) {
      // A batch still being submitted has no provider id yet; its submit
      // cancels it on return.
      if (!row.providerBatchId) continue
      if (!registered?.adapter.batch) {
        log.warn('batch.cancel-unavailable', { batchId: row.id, provider: row.provider })
        continue
      }
      try {
        await registered.adapter.batch.cancel(row.providerBatchId, registered.config)
        log.info('batch.cancelled', { batchId: row.id, provider: row.provider, providerBatchId: row.providerBatchId })
      } catch (err: unknown) {
        log.warn('batch.cancel-failed', { batchId: row.id, provider: row.provider, error: describeError(err) })
      }
    }
  }

  /**
   * `POST /runs/:id/cancel` for a run with provider batches: stop them at the
   * provider and never ingest them. If the sweep already handed the run off,
   * nothing else will report the cancellation, so it is reported here, once
   * (clearing the handoff marker is the claim). A sweep still running reports
   * its own.
   */
  async cancelRunBatches(runId: string, projectId: string): Promise<void> {
    const active = this.executing.get(runId)
    // The cancellation hook also reaches sweeps waiting on a minute budget.
    if (active && this.isRunCancelled(runId)) {
      for (const execution of active) execution.abort(new RunCancelledError(runId))
    }
    const ids = this.db.select({ id: providerBatches.id }).from(providerBatches)
      .where(and(eq(providerBatches.runId, runId), eq(providerBatches.projectId, projectId)))
      .all()
      .map(row => row.id)
    const marked = this.markBatchesCancelled(ids, 'Cancelled with its run.')
    if (!active) {
      const claimed = this.db.update(runs)
        .set({ pendingProviderErrors: null })
        .where(and(
          eq(runs.id, runId),
          eq(runs.projectId, projectId),
          eq(runs.status, RunStatuses.cancelled),
          isNotNull(runs.pendingProviderErrors),
        ))
        .run()
        .changes === 1
      if (claimed) {
        const telemetry = this.batchRunTelemetry(runId, projectId)
        this.handleCancelledRun(runId, projectId, telemetry.startTime, telemetry.executionContext, this.takeHandedOffCallLatencies(runId))
      }
    }
    await this.cancelAtProvider(marked)
  }

  /**
   * Read an ended batch's results into its run: every line mapped by
   * `custom_id` to its slot, parsed by the adapter's own parser and recorded
   * through the shared slot preparation, like a sync answer at the batch tier.
   *
   * Idempotent across crashes. Bounded chunks commit each snapshot together
   * with its outcome; handled lines are skipped on the next pass. The insert does
   * nothing on a slot that is already answered; the reservation of unbilled
   * lines is released under `quota_released`, in the same transaction that
   * marks the batch `ingested`. Answers are scored against the project's
   * identity as it is now, as a fill's are.
   */
  async ingestProviderBatch(batchId: string): Promise<ProviderBatchIngestResult> {
    const batch = this.db.select().from(providerBatches).where(eq(providerBatches.id, batchId)).get()
    if (batch?.status !== ProviderBatchStatuses.ended) return { kind: 'skipped' }
    const runStatus = this.db.select({ status: runs.status }).from(runs).where(eq(runs.id, batch.runId)).get()?.status
    if (runStatus !== RunStatuses.running) {
      this.markBatchesCancelled([batch.id], 'Cancelled because its run is no longer running.')
      return { kind: 'cancelled' }
    }
    const registered = this.registry.get(batch.provider)
    const capability = registered?.adapter.batch
    if (!registered || !capability || !registered.adapter.parseTrackedQueryResponse || !batch.providerBatchId) {
      throw new Error(`No ${batch.provider} batch API is configured to read batch ${batch.id}`)
    }

    const requests = new Map(this.db.select().from(providerBatchRequests)
      .where(eq(providerBatchRequests.batchId, batch.id)).all()
      .map(row => [row.id, row]))
    const ctx: SlotRecordingContext = { ...this.buildRunRecordingContext(batch.runId, batch.projectId), onInserted: () => {} }
    const pending: PreparedBatchLine[] = []
    let pendingBytes = 0
    const queued = new Set<string>()
    const flush = (): boolean => {
      if (pending.length === 0) return true
      // Remove the attempted chunk before writing: a failed transaction is
      // replayed by the next ingest, never silently retried by the stream catch.
      const chunk = pending.splice(0)
      pendingBytes = 0
      const settled = this.persistBatchLines(batch, chunk)
      if (!settled) return false
      for (const result of settled) {
        const request = requests.get(result.line.requestId)!
        requests.set(request.id, { ...request, outcome: result.outcome, error: result.line.error })
        result.line.slot?.report(result.inserted)
        result.line.report?.()
      }
      queued.clear()
      return true
    }
    try {
      let linesSinceYield = 0
      for await (const line of capability.results(batch.providerBatchId, registered.config)) {
        // Also yield when replaying handled or unknown lines from a large stream.
        if (linesSinceYield === BATCH_INGEST_CHUNK_SIZE) {
          await yieldToEventLoop()
          linesSinceYield = 0
        }
        linesSinceYield++
        const request = requests.get(line.customId)
        if (!request) {
          log.warn('batch.unknown-line', { batchId: batch.id, provider: batch.provider, customId: line.customId })
          continue
        }
        if (request.outcome !== null || queued.has(request.id)) continue
        // Cancelled while the lines were streaming: prepare nothing more. Lines
        // already handled skip this read; each chunk's write rechecks status.
        if (this.db.select({ status: providerBatches.status }).from(providerBatches)
          .where(eq(providerBatches.id, batch.id)).get()?.status !== ProviderBatchStatuses.ended) return { kind: 'cancelled' }
        // Preparation can await remote citation resolution; no write lock is held.
        const prepared = await this.prepareBatchLine(ctx, registered, batch, request, line)
        // These serialized fields dominate retained answer data. Avoid another
        // whole-payload serialization just to budget a chunk; one oversized
        // answer is allowed alone and flushed immediately.
        const payloadBytes = Buffer.byteLength(prepared.slot?.snapshot.rawResponse ?? '')
          + Buffer.byteLength(prepared.slot?.snapshot.answerText ?? '')
          + Buffer.byteLength(prepared.error ?? '')
        if (pending.length > 0 && pendingBytes + payloadBytes > BATCH_INGEST_PAYLOAD_BYTES) {
          if (!flush()) return { kind: 'cancelled' }
          await yieldToEventLoop()
          linesSinceYield = 0
        }
        pending.push(prepared)
        pendingBytes += payloadBytes
        queued.add(request.id)
        if (pending.length === BATCH_INGEST_CHUNK_SIZE || pendingBytes >= BATCH_INGEST_PAYLOAD_BYTES) {
          if (!flush()) return { kind: 'cancelled' }
          await yieldToEventLoop()
          linesSinceYield = 0
        }
      }
      if (!flush()) return { kind: 'cancelled' }
    } catch (err: unknown) {
      let failure = err
      if (!(failure instanceof RunCancelledError)) {
        // Keep the successfully prepared tail when a remote stream drops. The
        // next pass skips its committed ledger rows and resumes the missing ones.
        try {
          if (!flush()) return { kind: 'cancelled' }
        } catch (flushError: unknown) {
          failure = flushError
        }
      }
      if (!(failure instanceof RunCancelledError)) throw failure
      this.markBatchesCancelled([batch.id], 'Cancelled because its run is no longer running.')
      return { kind: 'cancelled' }
    } finally {
      // After the last chunk this ingest commits, and before it can finalize the run.
      this.reconcileRunAnswerFields(ctx, batch.projectId)
    }
    return this.completeBatchIngest(batch)
  }

  private async prepareBatchLine(
    ctx: SlotRecordingContext,
    registered: RegisteredProvider,
    batch: typeof providerBatches.$inferSelect,
    request: typeof providerBatchRequests.$inferSelect,
    line: ProviderBatchResultLine,
  ): Promise<PreparedBatchLine> {
    const base = { requestId: request.id, slot: null }
    if (line.type !== 'succeeded') return { ...base, outcome: unansweredOutcome(line.type), error: line.error }
    const { adapter } = registered
    if (!adapter.parseTrackedQueryResponse) throw new Error(`Provider ${adapter.name} cannot read a batch answer`)
    let raw: RawQueryResult
    try {
      raw = adapter.parseTrackedQueryResponse(line.body, resolveProviderModel(adapter.name, request.requestedModel))
    } catch (err: unknown) {
      const error = describeError(err)
      return {
        ...base,
        outcome: ProviderBatchRequestOutcomes.parse_failed,
        error,
        report: () => log.warn('batch.parse-failed', { runId: batch.runId, batchId: batch.id, provider: batch.provider, executionId: request.executionId, error }),
      }
    }
    const slot = await this.prepareSlot(ctx, registered, {
      executionId: request.executionId,
      queryText: request.queryText,
      context: request.requestedContext,
      queryId: request.queryId,
      requestedModel: request.requestedModel,
    }, raw, {
      idempotent: true,
      mode: ProviderDispatchModes.batch,
      providerBatchId: batch.id,
      pricingTier: PricingTiers.batch,
    })
    return { requestId: request.id, slot, outcome: ProviderBatchRequestOutcomes.recorded, error: null }
  }

  /** Snapshots and their replay ledger commit together, with no callbacks or awaits. */
  private persistBatchLines(batch: typeof providerBatches.$inferSelect, lines: readonly PreparedBatchLine[]) {
    return this.db.transaction((tx) => {
      if (tx.select({ status: providerBatches.status }).from(providerBatches)
        .where(eq(providerBatches.id, batch.id)).get()?.status !== ProviderBatchStatuses.ended) return null
      if (tx.select({ status: runs.status }).from(runs)
        .where(eq(runs.id, batch.runId)).get()?.status !== RunStatuses.running) throw new RunCancelledError(batch.runId)
      // Another ingester may have settled a line, or its query may have been
      // deleted while preparation awaited network evidence. One read per chunk.
      const current = new Map(tx.select({
        id: providerBatchRequests.id,
        outcome: providerBatchRequests.outcome,
        queryId: providerBatchRequests.queryId,
        executionId: providerBatchRequests.executionId,
      }).from(providerBatchRequests)
        .where(inArray(providerBatchRequests.id, lines.map(line => line.requestId))).all()
        .map(row => [row.id, row]))
      const settled: Array<{ line: PreparedBatchLine; outcome: ProviderBatchRequestOutcome; inserted: boolean }> = []
      for (const line of lines) {
        const request = current.get(line.requestId)
        if (!request || request.outcome !== null) continue
        // Settle each ledger row once, even if a chunk repeats its line.
        current.delete(line.requestId)
        let outcome = line.outcome
        let inserted = false
        if (line.slot) {
          const snapshot = { ...line.slot.snapshot, queryId: request.queryId }
          inserted = tx.insert(querySnapshots).values(snapshot).onConflictDoNothing().run().changes > 0
          if (!inserted) {
            const existing = tx.select({ providerBatchId: querySnapshots.providerBatchId }).from(querySnapshots)
              .where(and(
                eq(querySnapshots.runId, batch.runId),
                eq(querySnapshots.measurementExecutionId, request.executionId),
                eq(querySnapshots.provider, batch.provider),
              )).get()
            outcome = existing?.providerBatchId === batch.id
              ? ProviderBatchRequestOutcomes.recorded
              : ProviderBatchRequestOutcomes.duplicate
          }
        }
        tx.update(providerBatchRequests).set({ outcome, error: line.error })
          .where(and(eq(providerBatchRequests.id, request.id), isNull(providerBatchRequests.outcome))).run()
        settled.push({ line, outcome, inserted })
      }
      return settled
    }, { behavior: 'immediate' })
  }

  /** Close an ingest: counts, the unbilled lines' quota, and `ingested`, in one transaction. */
  private completeBatchIngest(batch: typeof providerBatches.$inferSelect): ProviderBatchIngestResult {
    const at = new Date().toISOString()
    const result = this.db.transaction((tx) => {
      const txDb = tx as unknown as DatabaseClient
      const current = txDb.select().from(providerBatches).where(eq(providerBatches.id, batch.id)).get()
      // Cancelled while its lines were being read: it keeps what was recorded
      // and nothing else changes.
      if (current?.status !== ProviderBatchStatuses.ended) return { kind: 'skipped' } as const
      // The stream is complete, so a request with no line was never answered.
      txDb.update(providerBatchRequests)
        .set({ outcome: ProviderBatchRequestOutcomes.errored, error: 'The provider returned no result for this request.' })
        .where(and(eq(providerBatchRequests.batchId, batch.id), isNull(providerBatchRequests.outcome)))
        .run()
      const tally = tallyBatchLedger(txDb, batch.id)
      const released = releaseUnbilledBatchQuota(txDb, current, tally.unbilled)
      txDb.update(providerBatches)
        .set({
          status: ProviderBatchStatuses.ingested,
          ingestedCount: tally.ingestedCount,
          recordedCount: tally.recordedCount,
          quotaReleased: current.quotaReleased + released,
          ingestedAt: at,
          updatedAt: at,
        })
        .where(and(eq(providerBatches.id, batch.id), eq(providerBatches.status, ProviderBatchStatuses.ended)))
        .run()
      const { recordedCount: recorded, notRecorded } = tally
      return { kind: 'ingested', recorded, notRecorded, released } as const
    })
    if (result.kind === 'ingested') {
      log.info('batch.ingested', {
        runId: batch.runId, batchId: batch.id, provider: batch.provider,
        recorded: result.recorded, notRecorded: result.notRecorded, released: result.released,
      })
    }
    return result
  }

  /**
   * Give up on an ended batch whose results cannot be read in time. It
   * becomes `cancelled` with what an interrupted ingest already recorded, and
   * the reservation of the lines that ingest saw go unbilled is released,
   * exactly as a complete ingest would have. A line nothing read keeps no
   * outcome and its reservation: the provider may have billed it.
   *
   * Returns whether this call gave the batch up.
   */
  abandonUnreadableProviderBatch(batchId: string, error: string): boolean {
    const at = new Date().toISOString()
    const abandoned = this.db.transaction((tx) => {
      const txDb = tx as unknown as DatabaseClient
      const claimed = txDb.update(providerBatches)
        .set({ status: ProviderBatchStatuses.cancelled, error, updatedAt: at })
        .where(and(eq(providerBatches.id, batchId), eq(providerBatches.status, ProviderBatchStatuses.ended)))
        .run()
        .changes === 1
      const batch = claimed ? txDb.select().from(providerBatches).where(eq(providerBatches.id, batchId)).get() : undefined
      if (!batch) return null
      const tally = tallyBatchLedger(txDb, batch.id)
      const released = releaseUnbilledBatchQuota(txDb, batch, tally.unbilled)
      txDb.update(providerBatches)
        .set({ ingestedCount: tally.ingestedCount, recordedCount: tally.recordedCount, quotaReleased: batch.quotaReleased + released })
        .where(eq(providerBatches.id, batch.id))
        .run()
      return { batch, tally, released }
    })
    if (!abandoned) return false
    const { batch, tally, released } = abandoned
    log.warn('batch.abandoned-unreadable', {
      runId: batch.runId,
      batchId: batch.id,
      provider: batch.provider,
      recorded: tally.recordedCount,
      unread: batch.requestCount - tally.ingestedCount,
      released,
    })
    return true
  }

  /**
   * Complete a partial plan run in place: record only the expected slots it
   * never answered, under the same run id, then finalize the run once.
   *
   * The parent run is never written from an error path and only ever leaves
   * `partial` through the completion compare-and-set, so a failed or
   * interrupted fill leaves the run as the sweep left it, plus any answers the
   * fill did record. Its timestamps, manifest and identity are never touched:
   * it stays the same sweep, with the same place in every history.
   */
  async executeRunFill(fillId: string): Promise<void> {
    const claim = this.db
      .update(runFills)
      .set({ status: 'running', startedAt: new Date().toISOString() })
      .where(and(eq(runFills.id, fillId), eq(runFills.status, 'queued')))
      .run()
    if (claim.changes !== 1) {
      log.warn('fill.not-claimed', { fillId })
      return
    }
    try {
      await this.runClaimedFill(fillId)
    } catch (err: unknown) {
      // Only the database can throw this far out (every provider error is
      // caught per slot). Never leave the attempt `running`: that would block
      // every later fill for the project until a restart.
      const error = describeError(err)
      log.error('fill.aborted', { fillId, error })
      this.db.update(runFills)
        .set({ status: 'failed', finishedAt: new Date().toISOString(), error })
        .where(and(eq(runFills.id, fillId), eq(runFills.status, 'running')))
        .run()
    }
  }

  private async runClaimedFill(fillId: string): Promise<void> {
    const fill = this.db.select().from(runFills).where(eq(runFills.id, fillId)).get()
    if (!fill) return
    const { runId, projectId } = fill
    const requested = new Set(parseJsonColumn<string[]>(fill.providers, []).map(provider => provider.trim().toLocaleLowerCase('en')))
    const providerDispatchCounts = new Map<ProviderName, number>()
    const providerReservations = new Map<ProviderName, { scope: string; period: string; reserved: number }>()
    const providerErrors = new Map<ProviderName, string>()
    const refusals = new Map<ProviderName, string>()
    let filled = 0
    let fatal: string | null = null
    let superseded = false
    // Hoisted so a cancelled or failed fill still reconciles what it wrote.
    let recording: RunRecordingContext | undefined

    try {
      const run = this.getRunState(runId)
      if (!run) throw new Error(`Run ${runId} not found`)
      if (run.status !== 'partial') throw new Error(`Run ${runId} is ${run.status}; only a partial run can be filled`)
      const runCreatedAt = this.db.select({ createdAt: runs.createdAt }).from(runs).where(eq(runs.id, runId)).get()!.createdAt
      // The same identity the sweep matched against, read the same way.
      recording = this.buildRunRecordingContext(runId, projectId)
      const projectQueries = this.db.select().from(queries).where(eq(queries.projectId, projectId)).all()
      const plan = resolvePlanExecution(run, projectQueries)
      if (!plan) throw new Error(`Run ${runId} did not measure a published plan`)

      // What is missing is decided now, not at admission: an earlier fill or a
      // racing writer may have recorded slots in between.
      const recorded = new Set(
        this.db.select({ executionId: querySnapshots.measurementExecutionId, provider: querySnapshots.provider })
          .from(querySnapshots).where(eq(querySnapshots.runId, runId)).all()
          .flatMap(row => row.executionId ? [measurementSlotKey(row.executionId, row.provider)] : []),
      )
      const unitsByProvider = new Map<ProviderName, PlanExecutionUnit[]>()
      for (const [provider, units] of plan.unitsByProvider) {
        if (requested.size > 0 && !requested.has(provider)) continue
        const missing = units.filter(unit => !recorded.has(measurementSlotKey(unit.executionId, provider)))
        if (missing.length > 0) unitsByProvider.set(provider, missing)
      }

      const activeProviders: RegisteredProvider[] = []
      for (const provider of unitsByProvider.keys()) {
        const registered = this.registry.get(provider)
        if (!registered) providerErrors.set(provider, `No ${provider} provider is configured on this instance, so its missing answers did not run.`)
        else if (!isEligibleFor(registered.adapter, ProviderWorkflows['visibility-sweep'], 'explicit')) providerErrors.set(provider, `${provider} does not run visibility sweeps, so its missing answers did not run.`)
        else activeProviders.push(registered)
      }

      // Reserve what this fill will dispatch, never the run's whole manifest.
      const todayPeriod = getCurrentUsageDay()
      const dispatchable: RegisteredProvider[] = []
      for (const registered of activeProviders) {
        const name = registered.adapter.name
        const count = unitsByProvider.get(name)?.length ?? 0
        const scope = `${projectId}:${adapterConnectionName(registered.adapter)}`
        const limit = registered.config.quotaPolicy.maxRequestsPerDay
        const quota = reserveDailyQueryQuota(this.db, { scope, period: todayPeriod, count, limit })
        if (!quota.reserved) {
          providerErrors.set(name, `Daily quota exceeded for ${name}: ${quota.used} queries used today, limit is ${limit}. This fill needs ${count} more.`)
          continue
        }
        providerReservations.set(name, { scope, period: todayPeriod, reserved: count })
        dispatchable.push(registered)
      }

      const executionGates = new Map<ProviderName, ProviderExecutionGate>()
      for (const registered of dispatchable) {
        executionGates.set(
          registered.adapter.name,
          getSharedProviderExecutionGate(
            adapterConnectionName(registered.adapter),
            registered.config.quotaPolicy.maxConcurrency,
            registered.config.quotaPolicy.maxRequestsPerMinute,
          ),
        )
      }

      const consecutiveFailures = new Map<ProviderName, number>()
      const stopped = new Set<ProviderName>()
      const newerSweepExists = (): boolean => {
        if (!superseded && newerFullSweep(this.db, { id: runId, projectId, createdAt: runCreatedAt })) {
          superseded = true
          log.warn('fill.superseded', { fillId, runId })
        }
        return superseded
      }
      let removed = false
      const attemptRemoved = (): boolean => {
        if (!removed && this.db.select({ status: runFills.status }).from(runFills).where(eq(runFills.id, fillId)).get()?.status !== 'running') {
          removed = true
          log.warn('fill.attempt-removed', { fillId, runId })
        }
        return removed
      }
      const slotRecorded = (provider: ProviderName, executionId: string): boolean => this.db
        .select({ id: querySnapshots.id })
        .from(querySnapshots)
        .where(and(
          eq(querySnapshots.runId, runId),
          eq(querySnapshots.measurementExecutionId, executionId),
          eq(querySnapshots.provider, provider),
        ))
        .get() !== undefined

      const ctx: PlanSlotContext = {
        ...recording,
        executionGates,
        providerDispatchCounts,
        providerErrors,
        refusals,
        onInserted: () => { filled++ },
        fill: {
          shouldSkip: (provider, executionId) =>
            stopped.has(provider) || attemptRemoved() || newerSweepExists() || slotRecorded(provider, executionId),
          onOutcome: (provider, ok) => {
            if (ok) {
              consecutiveFailures.set(provider, 0)
              return
            }
            const failures = (consecutiveFailures.get(provider) ?? 0) + 1
            consecutiveFailures.set(provider, failures)
            if (failures >= RUN_FILL_PROVIDER_BREAKER && !stopped.has(provider)) {
              stopped.add(provider)
              log.warn('fill.provider-stopped', { fillId, runId, provider, failures })
            }
          },
        },
      }

      log.info('fill.dispatch', {
        fillId,
        runId,
        missing: Object.fromEntries([...unitsByProvider].map(([provider, units]) => [provider, units.length])),
      })
      const unitsFor = (registered: RegisteredProvider): PlanExecutionUnit[] => unitsByProvider.get(registered.adapter.name) ?? []
      const apiProviders = dispatchable.filter(p => !isBrowserProvider(p.adapter.name))
      const browserProviders = dispatchable.filter(p => isBrowserProvider(p.adapter.name))
      // Pulled, not queued up front: at most the provider's concurrency sits in
      // its gate at once, so a stop (breaker, newer sweep, removed attempt)
      // takes effect on the very next slot instead of after every queued one
      // has cycled through the rate limiter.
      await runWithConcurrency(apiProviders, resolveProviderFanout(), async (registered) => {
        await runWithConcurrency(
          unitsFor(registered),
          Math.max(1, registered.config.quotaPolicy.maxConcurrency),
          unit => this.executePlanSlot(ctx, registered, unit),
        )
      })
      for (const registered of browserProviders) {
        for (const unit of unitsFor(registered)) await this.executePlanSlot(ctx, registered, unit)
      }
      addRefusals(providerErrors, refusals)
    } catch (err: unknown) {
      fatal = describeError(err)
      log.error('fill.failed', { fillId, runId, error: fatal })
    } finally {
      // After the last write, success, cancel or failure alike: answers stored
      // after a mid-fill identity change are rescored against the current one.
      if (recording) this.reconcileRunAnswerFields(recording, projectId)
      this.flushProviderUsage(providerDispatchCounts, providerReservations)
    }

    const outcome = this.finalizeRunFill({ fillId, runId, filled, fatal, providerErrors, superseded })
    log.info('fill.finished', { fillId, runId, filled, ...outcome })
    // The run is whole now, so the parts of the post-run pipeline that were
    // held back while it was partial run for the first time: insights, the
    // citation gained/lost transitions and Aero. Its `run.completed` already
    // went out with the partial status, so the `fill` origin keeps the
    // notifier from sending a second one. A newer sweep owns "latest", so a
    // completion it overtook stays quiet.
    if (outcome.justCompleted && !outcome.superseded && this.onRunCompleted) {
      this.onRunCompleted(runId, projectId, { origin: 'fill' }).catch((err: unknown) => {
        log.error('notification.callback-failed', { runId, error: describeError(err) })
      })
    }
  }

  /** Record the fill's outcome and, if the run is now whole, complete it exactly once. */
  private finalizeRunFill(input: {
    fillId: string
    runId: string
    filled: number
    fatal: string | null
    providerErrors: ReadonlyMap<ProviderName, string>
    superseded: boolean
  }): { justCompleted: boolean; superseded: boolean } {
    const finishedAt = new Date().toISOString()
    return this.db.transaction((tx) => {
      const txDb = tx as unknown as DatabaseClient
      // Checked again here, not only before each dispatch: a sweep queued
      // while the last slot was in flight still owns "latest".
      const parent = txDb.select({ projectId: runs.projectId, createdAt: runs.createdAt, error: runs.error })
        .from(runs).where(eq(runs.id, input.runId)).get()
      const superseded = input.superseded
        || (parent !== undefined && newerFullSweep(txDb, { id: input.runId, projectId: parent.projectId, createdAt: parent.createdAt }) !== undefined)
      const state = measurementRunSlotState(txDb, input.runId)
      const status = fillFinalStatus(state.planned, state.readable, state.missing.length, state.hasUnboundSnapshot, input.filled)
      const complete = status === RunFillStatuses.completed
      let justCompleted = false
      if (complete) {
        justCompleted = txDb.update(runs)
          .set({ status: 'completed', error: null })
          .where(and(eq(runs.id, input.runId), eq(runs.status, 'partial')))
          .run().changes === 1
        if (justCompleted && parent) recordSentimentCompletion(tx, { projectId: parent.projectId, runId: input.runId, completionKey: input.fillId, completedAt: finishedAt, fillOrigin: input.fillId })
      } else if (state.readable && !input.fatal) {
        // The run's error names only providers that still have gaps. A
        // provider this fill tried carries its new reason; any other keeps
        // its original entry untouched, raw detail included.
        const previous = parseRunError(parent?.error)?.providers
        const fresh = buildProviderRunError(input.providerErrors).providers
        const remaining = new Map<string, number>()
        for (const slot of state.missing) remaining.set(slot.provider, (remaining.get(slot.provider) ?? 0) + 1)
        const providers = Object.fromEntries<RunProviderErrorDto>([...remaining].map(([provider, count]) => [
          provider,
          ownValue(fresh, provider) ?? ownValue(previous, provider) ?? { message: `Expected measurements not run yet: ${count}.` },
        ]))
        txDb.update(runs)
          .set({ error: serializeRunError({ providers }) })
          .where(and(eq(runs.id, input.runId), eq(runs.status, 'partial')))
          .run()
      }

      const reason = input.fatal
        ?? (superseded ? 'Stopped because a newer sweep started; no answers were added behind it.' : null)
        ?? (input.providerErrors.size > 0 ? formatRunErrorOneLine(buildRunErrorFromMessages(input.providerErrors)) : null)
      txDb.update(runFills)
        .set({ status, filled: input.filled, error: complete ? null : reason, finishedAt })
        .where(eq(runFills.id, input.fillId))
        .run()
      return { justCompleted, superseded }
    })
  }

  /**
   * The plan-aware unit of work: one execution node, one provider.
   *
   * Deliberately a separate worker from the legacy query-by-query path rather
   * than a generalization of it. The legacy path is the behaviour every
   * planless project already depends on; leaving its body alone is what
   * makes "planless is byte-identical" a fact rather than a hope.
   *
   * Gate, call, then `recordSlot`. A method rather than a closure inside
   * `executeRun` so a sweep and a fill record a slot through the same code: a
   * filled answer is indistinguishable from one the sweep recorded itself,
   * which is what lets it count.
   */
  private async executePlanSlot(
    ctx: PlanSlotContext,
    registeredProvider: RegisteredProvider,
    unit: PlanExecutionUnit,
    queue?: SweepQueue,
  ): Promise<void> {
    const { adapter, config: providerConfig } = registeredProvider
    const providerName = adapter.name
    const { domains: competitorDomains } = ctx.competitorsFor(unit.executionId)
    const gate = queue ?? ctx.executionGates.get(providerName)
    if (!gate) {
      throw new Error(`Missing execution gate for provider ${providerName}`)
    }
    // The manifest froze which model answers this slot. Honouring today's
    // project setting instead would change what a stored row means without
    // anything recording that it moved. A retired id frozen on an immutable
    // revision is sent as the id that answers now, as a batch line is.
    const config = unit.requestedModel
      ? { ...providerConfig, model: resolveProviderModel(providerName, unit.requestedModel) }
      : providerConfig

    // A fill checks before joining the provider's queue: a slot it skips must
    // not take a rate-limit token that this fill, or another run sharing the
    // gate, is waiting on.
    if (ctx.fill?.shouldSkip(providerName, unit.executionId)) return
    try {
      await gate.run(async () => {
        if (!queue) this.throwIfRunCancelled(ctx.runId)
        // A fill checks again once its turn comes, before paying for the call:
        // another writer may have recorded the slot, its breaker may have
        // stopped this provider, or a newer sweep may have started meanwhile.
        if (ctx.fill?.shouldSkip(providerName, unit.executionId)) return
        const stoppedBy = ctx.breaker?.stoppedBy(providerName)
        if (stoppedBy !== undefined) {
          log.warn('query.skipped', { runId: ctx.runId, provider: providerName, query: unit.queryText, executionId: unit.executionId, reason: 'provider-failing', error: stoppedBy })
          return
        }
        ctx.providerDispatchCounts.set(providerName, (ctx.providerDispatchCounts.get(providerName) ?? 0) + 1)

        const callStartedAt = Date.now()
        const call = () => adapter.executeTrackedQuery(
          { query: unit.queryText, canonicalDomains: ctx.allDomains, competitorDomains, location: unit.context ?? undefined },
          config,
        )
        // A sweep counts the outcome inside the gate, before the next slot is let through.
        const raw = ctx.breaker ? await ctx.breaker.track(providerName, call) : await call()
        recordCallLatency(ctx.callLatencies, providerName, callStartedAt)

        // Recorded inside the gate: resolving cited URLs is part of the slot's
        // turn, so the provider's concurrency bounds it too.
        await this.recordSlot(ctx, registeredProvider, unit, raw, SYNC_SLOT_DISPATCH)
      })
    } catch (err: unknown) {
      if (err instanceof RunCancelledError) {
        throw err
      }

      const msg = describeError(err)
      // A refused query is not a failure: a fill's breaker does not count it either.
      if (err instanceof PromptRefusedError) {
        log.warn('query.refused', { runId: ctx.runId, provider: providerName, query: unit.queryText, executionId: unit.executionId, error: msg })
        if (!ctx.refusals.has(providerName)) ctx.refusals.set(providerName, msg)
        return
      }
      const stack = err instanceof Error ? err.stack : undefined
      log.error('query.failed', { runId: ctx.runId, provider: providerName, query: unit.queryText, executionId: unit.executionId, error: msg, stack })
      if (!ctx.providerErrors.has(providerName)) {
        ctx.providerErrors.set(providerName, msg)
      }
      ctx.fill?.onOutcome(providerName, false)
    }
  }

  /**
   * Record one provider answer into its plan slot: everything after the call.
   *
   * The single writer of plan answers, whatever produced the answer, so a row
   * means the same thing on every path. Throws `RunCancelledError` when the
   * run was cancelled before the row is written, and lets any other failure
   * propagate for the caller to charge to the provider. Resolves to whether
   * this call wrote the row: an idempotent insert that finds the slot taken
   * writes nothing and resolves false.
   */
  private async recordSlot(
    ctx: SlotRecordingContext,
    registeredProvider: RegisteredProvider,
    unit: PlanExecutionUnit,
    raw: RawQueryResult,
    dispatch: SlotDispatch,
  ): Promise<boolean> {
    const prepared = await this.prepareSlot(ctx, registeredProvider, unit, raw, dispatch)
    this.throwIfRunCancelled(ctx.runId)
    const insert = this.db.insert(querySnapshots).values(prepared.snapshot)
    const written = ctx.fill || dispatch.idempotent ? insert.onConflictDoNothing().run() : insert.run()
    prepared.report(written.changes > 0)
    return written.changes > 0
  }

  /** Resolve network/file evidence and derived fields before opening a write transaction. */
  private async prepareSlot(
    ctx: SlotRecordingContext,
    registeredProvider: RegisteredProvider,
    unit: PlanExecutionUnit,
    raw: RawQueryResult,
    dispatch: SlotDispatch,
  ): Promise<PreparedSlot> {
    const { adapter } = registeredProvider
    const providerName = adapter.name
    const { domains: competitorDomains, aliases: competitorAliases } = ctx.competitorsFor(unit.executionId)
    const requestedContext = unit.context
    // Only a provider that actually forwards the location may say the
    // answer was measured from there. Everything else stores null, which
    // reads as "no claim" rather than as the place we asked for.
    const supportedContext = requestedContext && raw.evidence
      ? (raw.evidence.location.status === LocationTreatmentStatuses.applied
        ? { status: 'applied' as const, resolved: requestedContext }
        : { status: 'ignored' as const })
      : requestedContext && providerSupportsLocationContext(adapter)
        ? { status: 'applied' as const, resolved: requestedContext }
        : requestedContext && isOpenRouterRoute(providerName) ? { status: 'ignored' as const } : null

    this.throwIfRunCancelled(ctx.runId)

    const providerResult = adapter.normalizeResult(raw)
    const rawGroundingSources = providerResult.groundingSources
    const normalized = {
      ...providerResult,
      groundingSources: Array.isArray(rawGroundingSources) ? rawGroundingSources : [],
    }
    let citedUrlCapture: CitedUrlCapture
    try {
      citedUrlCapture = await captureCitedUrls(providerName, rawGroundingSources, raw.evidence ? { directCitedSources: hasDirectCitedUrls(raw.evidence) } : {})
    } catch (err: unknown) {
      citedUrlCapture = {
        citedUrls: [],
        captureStatus: 'failed',
        sourceCount: normalized.groundingSources.length,
        resolvedCount: 0,
        captureVersion: CITED_URL_CAPTURE_VERSION,
      }
      log.warn('query.cited-url-capture-failed', {
        runId: ctx.runId,
        provider: providerName,
        query: unit.queryText,
        error: describeError(err),
      })
    }
    this.throwIfRunCancelled(ctx.runId)

    const citationState = determineCitationState(normalized, ctx.citationOwnership.domains, ctx.citationOwnership.ownedUrlPrefixes, citedUrlCapture.citedUrls)
    const answerMentioned = determineAnswerMentioned(
      normalized.answerText,
      ctx.allBrandNames,
      ctx.allDomains,
    )
    const overlap = computeCompetitorOverlap(normalized, competitorDomains, competitorAliases)
    const extractedCompetitors = extractRecommendedCompetitors(
      normalized.answerText,
      ctx.allDomains,
      normalized.citedDomains,
      competitorDomains,
      ctx.allBrandNames,
      competitorAliases,
    )
    const answerContext = supportedContext
      && isSearchLocationIgnored(providerName, normalized.retrievalStatus)
      ? { status: 'ignored' as const }
      : supportedContext

    const snapshotId = crypto.randomUUID()
    let screenshotRelPath: string | null = null
    if (raw.screenshotPath && fs.existsSync(raw.screenshotPath)) {
      const screenshotDir = path.join(os.homedir(), '.canonry', 'screenshots', ctx.runId)
      if (!fs.existsSync(screenshotDir)) fs.mkdirSync(screenshotDir, { recursive: true })
      const destPath = path.join(screenshotDir, `${snapshotId}.png`)
      fs.renameSync(raw.screenshotPath, destPath)
      screenshotRelPath = `${ctx.runId}/${snapshotId}.png`
    }

    const snapshot: typeof querySnapshots.$inferInsert = {
      id: snapshotId,
      runId: ctx.runId,
      queryId: unit.queryId,
      queryText: unit.queryText,
      provider: providerName,
      // `model` is what was REQUESTED and `served_model` is what
      // answered. The manifest froze the request, so it is the
      // authority here: an adapter that reports its own default rather
      // than what it was handed would otherwise overwrite the identity
      // the revision recorded, and nothing would show that it moved.
      model: unit.requestedModel ?? raw.model,
      servedModel: raw.servedModel ?? null,
      citationState,
      answerMentioned,
      answerText: normalized.answerText,
      citedDomains: normalized.citedDomains,
      citedUrls: citedUrlCapture.citedUrls,
      captureStatus: citedUrlCapture.captureStatus,
      sourceCount: citedUrlCapture.sourceCount,
      resolvedCount: citedUrlCapture.resolvedCount,
      captureVersion: citedUrlCapture.captureVersion,
      retrievalStatus: normalized.retrievalStatus,
      retrievalContract: raw.retrievalContract,
      competitorOverlap: overlap,
      recommendedCompetitors: extractedCompetitors,
      // Only claim the geography the provider actually honoured. A
      // requested-but-unsupported or ignored context stores `location: null`.
      location: answerContext?.status === 'applied' ? requestedContext?.label ?? null : null,
      measurementExecutionId: unit.executionId,
      requestedContext,
      supportedContext: answerContext,
      screenshotPath: screenshotRelPath,
      rawResponse: JSON.stringify({
        model: raw.model,
        servedModel: raw.servedModel ?? null,
        groundingSources: normalized.groundingSources,
        searchQueries: normalized.searchQueries,
        ...(normalized.retrievedSources != null ? { retrievedSources: normalized.retrievedSources } : {}),
        apiResponse: raw.rawResponse,
      }),
      dispatchMode: dispatch.mode,
      providerBatchId: dispatch.providerBatchId,
      stopReason: raw.stopReason ?? null,
      // Priced by the engine that answered: the id `model` stores, resolved
      // when a revision froze one the provider has since retired.
      usage: buildSnapshotUsage(raw.usage, {
        provider: providerName,
        model: resolveProviderModel(providerName, unit.requestedModel ?? raw.model),
        tier: dispatch.pricingTier,
        overrides: registeredProvider.config.pricing,
      }),
      answerEvidence: raw.evidence ?? null,
      createdAt: new Date().toISOString(),
    }
    return {
      snapshot,
      report: (inserted) => {
        if (inserted) ctx.onInserted()
        ctx.fill?.onOutcome(providerName, true)
        log.info('query.citation', {
          runId: ctx.runId,
          provider: providerName,
          query: unit.queryText,
          executionId: unit.executionId,
          location: requestedContext?.label ?? null,
          citationState,
          answerMentioned,
        })
      },
    }
  }

  /**
   * Rebuild a run's recording identity from the database, for a path that
   * records into a run after the sweep that started it. It reads the rows the
   * sweep read, the same way, so it matches what the sweep matched unless the
   * project's identity or competitor list changed in between.
   */
  private buildRunRecordingContext(runId: string, projectId: string): RunRecordingContext {
    const run = this.db
      .select({ measurementPlanVersionId: runs.measurementPlanVersionId })
      .from(runs)
      .where(and(eq(runs.id, runId), eq(runs.projectId, projectId)))
      .get()
    if (!run) throw new Error(`Run ${runId} not found`)
    const project = this.db.select().from(projects).where(eq(projects.id, projectId)).get()
    if (!project) throw new Error(`Project ${projectId} not found`)
    const projectCompetitors = this.db.select().from(competitors).where(eq(competitors.projectId, projectId)).orderBy(competitors.domain).all()
    return runRecordingContext(this.db, {
      runId,
      measurementPlanVersionId: run.measurementPlanVersionId,
      project,
      competitors: projectCompetitors,
      marketNames: readMarketCompetitorNames(this.db, projectId),
    })
  }

  /**
   * Rescore a run's stored answer fields when the identity they are scored
   * against changed after `recording` read it (`answerIdentityChanged`).
   *
   * Saving a competitor alias, a detection pass that changes a competitor's
   * auto-detected names, or a project alias edit rescores the stored answers
   * once (`onCompetitorAliasesChanged`, `onAliasesChanged`). A writer that read
   * the identity before the edit keeps scoring with it, so an answer it stores
   * afterwards would disagree with an identical one the edit rescored. Each
   * writer calls this after its last write: when its identity is no longer
   * current, the whole run gets the pass the edit ran, the competitor fields
   * only, or `answer_mentioned` too when the project's own identity moved. A
   * failure is logged and never fails the writer.
   */
  private reconcileRunAnswerFields(recording: RunRecordingContext, projectId: string): void {
    try {
      const current = readAnswerIdentity(this.db, projectId)
      if (!current || !answerIdentityChanged(recording.identity, current.fingerprint)) return
      const full = recording.identity.project !== current.fingerprint.project
      const result = backfillProjectAnswerMentions(this.db, projectId, { competitorFieldsOnly: !full, runId: recording.runId })
      log.info('run.answer-fields-rescored', { runId: recording.runId, projectId, full, ...result })
    } catch (err: unknown) {
      log.error('run.answer-fields-rescore-failed', { runId: recording.runId, projectId, error: describeError(err) })
    }
  }

  private incrementUsage(scope: string, metric: string, count: number): void {
    const now = new Date().toISOString()
    const period = now.slice(0, 10)

    this.db.insert(usageCounters).values({
      id: crypto.randomUUID(),
      scope,
      period,
      metric,
      count,
      updatedAt: now,
    }).onConflictDoUpdate({
      target: [usageCounters.scope, usageCounters.period, usageCounters.metric],
      set: { count: sql`${usageCounters.count} + ${count}`, updatedAt: now },
    }).run()
  }

  private flushProviderUsage(
    providerDispatchCounts: ReadonlyMap<ProviderName, number>,
    providerReservations: Map<ProviderName, { scope: string; period: string; reserved: number }>,
  ): void {
    for (const [providerName, reservation] of providerReservations.entries()) {
      const dispatched = providerDispatchCounts.get(providerName) ?? 0
      releaseDailyQueryQuota(this.db, { scope: reservation.scope, period: reservation.period, count: Math.max(0, reservation.reserved - dispatched) })
    }
    providerReservations.clear()
  }

  /** Public model catalogs by telemetry connection, from the registered adapters. */
  private telemetryModelAllowlist(): Map<string, PublicModelCatalog> {
    const byConnection = new Map<string, PublicModelCatalog>()
    for (const { adapter } of this.registry.getAll()) {
      const connection = telemetryConnectionName(adapter.name)
      const registry = adapter.modelRegistry
      if (!registry) continue
      const known = new Map<string, { id: string }>()
      for (const id of [registry.defaultModel, ...(registry.knownModels ?? []).map(model => model.id)]) {
        const parsed = modelIdSchema.safeParse(id)
        if (parsed.success) known.set(parsed.data, { id: parsed.data })
      }
      if (known.size === 0) continue
      const existing = byConnection.get(connection)
      const merged = new Map<string, { id: string }>([
        ...(existing?.knownModels ?? []).map(model => [model.id, { id: model.id }] as const),
        ...known,
      ])
      byConnection.set(connection, {
        defaultModel: existing?.defaultModel ?? registry.defaultModel,
        knownModels: [...merged.values()],
      })
    }
    return byConnection
  }

  /** The answers a run stored, for `run.completed`. Telemetry only: a failed read reports none. */
  private runAnswerUsage(runId: string): RunAnswerUsage[] {
    try {
      return this.db
        .select({ provider: querySnapshots.provider, usage: querySnapshots.usage, dispatchMode: querySnapshots.dispatchMode, model: querySnapshots.model, servedModel: querySnapshots.servedModel })
        .from(querySnapshots)
        .where(eq(querySnapshots.runId, runId))
        .all()
    } catch (err: unknown) {
      log.warn('telemetry.run-usage-read-failed', { runId, error: describeError(err) })
      return []
    }
  }

  private takeHandedOffCallLatencies(runId: string): ReadonlyMap<ProviderName, readonly number[]> | undefined {
    const latencies = this.handedOffCallLatencies.get(runId)
    this.handedOffCallLatencies.delete(runId)
    return latencies
  }

  /**
   * How many runs of the same kind, created before this one, failed or came
   * back partial in a row. Telemetry only: it feeds `failureStreak` and the
   * sampling of runs stuck failing the same way. Probes do not count, other run
   * kinds (syncs, audits) neither break nor extend a streak, and a run aborted
   * before any provider was called (`run.aborted`, never a failed
   * `run.completed`) is skipped, so every failure counted was also reported.
   */
  private priorFailureStreak(projectId: string, currentRunId: string): number {
    try {
      const current = this.db
        .select({ kind: runs.kind, createdAt: runs.createdAt })
        .from(runs)
        .where(eq(runs.id, currentRunId))
        .get()
      if (!current) return 0
      const recent = this.db
        .select({ status: runs.status, error: runs.error })
        .from(runs)
        .where(and(
          eq(runs.projectId, projectId),
          eq(runs.kind, current.kind),
          lt(runs.createdAt, current.createdAt),
          ne(runs.trigger, RunTriggers.probe),
          inArray(runs.status, ['completed', 'partial', 'failed']),
        ))
        .orderBy(desc(runs.createdAt))
        .limit(FAILURE_STREAK_LOOKBACK)
        .all()
      let streak = 0
      for (const row of recent) {
        if (row.status === 'completed') break
        if (row.status === 'failed' && row.error && classifyStoredRunAbortReason(row.error)) continue
        streak++
      }
      return streak
    } catch {
      // A lookup failure must never cost the run its telemetry.
      return 0
    }
  }

  private hasPriorActivation(projectId: string, currentRunId: string): boolean {
    return this.db
      .select({ id: querySnapshots.id })
      .from(querySnapshots)
      .innerJoin(runs, eq(querySnapshots.runId, runs.id))
      .where(and(
        eq(runs.projectId, projectId),
        eq(runs.kind, 'answer-visibility'),
        inArray(runs.status, ['completed', 'partial']),
        ne(runs.trigger, 'probe'),
        ne(runs.id, currentRunId),
      ))
      .limit(1)
      .get() !== undefined
  }

  private getRunState(runId: string): RunState | undefined {
    return this.db
      .select({
        kind: runs.kind,
        status: runs.status,
        finishedAt: runs.finishedAt,
        error: runs.error,
        trigger: runs.trigger,
        queries: runs.queries,
        measurementPlanVersionId: runs.measurementPlanVersionId,
        measurementManifest: runs.measurementManifest,
        providerDispatchModes: runs.providerDispatchModes,
        pendingProviderErrors: runs.pendingProviderErrors,
        skippedProviders: runs.skippedProviders,
      })
      .from(runs)
      .where(eq(runs.id, runId))
      .get()
  }

  private isRunCancelled(runId: string): boolean {
    // Status only. This runs before and after every provider call, and
    // `getRunState` now also reads the run's measurement manifest — decoding
    // that JSON a few times per query to answer a yes/no question would be
    // pure waste.
    return this.db
      .select({ status: runs.status })
      .from(runs)
      .where(eq(runs.id, runId))
      .get()?.status === 'cancelled'
  }

  private throwIfRunCancelled(runId: string): void {
    if (this.isRunCancelled(runId)) {
      throw new RunCancelledError(runId)
    }
  }

  private handleCancelledRun(
    runId: string,
    projectId: string,
    startTime: number,
    context: RunExecutionContext,
    callLatencies?: ReadonlyMap<ProviderName, readonly number[]>,
  ): void {
    const currentRun = this.getRunState(runId)
    if (currentRun && !currentRun.finishedAt) {
      this.db
        .update(runs)
        .set({
          finishedAt: new Date().toISOString(),
          error: currentRun.error ?? 'Cancelled by user',
        })
        .where(eq(runs.id, runId))
        .run()
    }

    trackEvent(
      'run.completed',
      buildRunCompletedProps({
        status: 'cancelled',
        providerCount: context.providerCount,
        providers: context.providers,
        queryCount: context.queryCount,
        startTime,
        trigger: context.trigger,
        canonicalDomain: context.canonicalDomain,
        location: context.location,
        answers: this.runAnswerUsage(runId),
        callLatencies,
        allowedModels: this.telemetryModelAllowlist(),
      }),
      { errorCode: 'RUN_CANCELLED' },
    )

    if (this.onRunCompleted) {
      this.onRunCompleted(runId, projectId).catch((err: unknown) => {
        log.error('notification.callback-failed', { runId, error: describeError(err) })
      })
    }
  }
}


function buildPhases(input: {
  startTime: number
  providerCallStart: number | undefined
  providerCallEnd: number | undefined
}): RunPhaseTimings | undefined {
  const total_ms = Date.now() - input.startTime
  // Pre-provider failures (missing project, no providers, quota) never reach
  // the provider-call section, so report only total_ms in that case rather
  // than emit zeros that would skew percentile dashboards.
  if (input.providerCallStart === undefined) {
    return { setup_ms: total_ms, provider_call_ms: 0, total_ms }
  }
  const setup_ms = input.providerCallStart - input.startTime
  const provider_call_ms = (input.providerCallEnd ?? Date.now()) - input.providerCallStart
  return { setup_ms, provider_call_ms, total_ms }
}
