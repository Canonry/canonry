import { eq } from 'drizzle-orm'
import {
  FeatureNames,
  OutcomeReasonCodes,
  OutcomeStatuses,
  OutcomeSurfaces,
  OutcomeTriggers,
  RunTriggers,
  SeoRunStatuses,
  bucketDuration,
  compareText,
  type FeatureCompletedProperties,
  type OutcomeReasonCode,
  type OutcomeStatus,
  type SeoAdapterReceipt,
  type SeoRunStatus,
} from '@canonry/canonry-contracts'
import { currentSeoTasks, runs, seoJobs, seoTasks, type DatabaseClient } from '@canonry/canonry-db'

export interface SeoOutcomeJob {
  status: SeoRunStatus
  cancelRequested?: boolean | null
  createdAt?: string | null
  startedAt?: string | null
  finishedAt?: string | null
}

export interface SeoOutcomeTask {
  id: string
  status: SeoRunStatus
  retryOf?: string | null
  actualMicros?: number | null
  reconciliation?: unknown
  receipts?: readonly Pick<SeoAdapterReceipt, 'statusCode'>[] | null
}

export interface SeoOutcomeRun {
  trigger?: string | null
}

export interface SeoOutcomeInput {
  job: SeoOutcomeJob
  tasks?: readonly SeoOutcomeTask[]
  run?: SeoOutcomeRun | null
  trigger?: string | null
  /** An internal refusal reason (policy, missing connection) overriding the status default. */
  reasonOverride?: OutcomeReasonCode
}

const OUTCOME_STATUS_BY_SEO_STATUS: Partial<Record<SeoRunStatus, OutcomeStatus>> = {
  [SeoRunStatuses.completed]: OutcomeStatuses.succeeded,
  [SeoRunStatuses.partial]: OutcomeStatuses.partial,
  [SeoRunStatuses.failed]: OutcomeStatuses.failed,
  [SeoRunStatuses.cancelled]: OutcomeStatuses.cancelled,
}

const DATAFORSEO_REASONS: Readonly<Record<number, OutcomeReasonCode>> = {
  40000: OutcomeReasonCodes.INTERNAL,
  40006: OutcomeReasonCodes.RATE_LIMITED,
  40100: OutcomeReasonCodes.INVALID_CREDENTIALS,
  40104: OutcomeReasonCodes.INVALID_CREDENTIALS,
  40200: OutcomeReasonCodes.BILLING,
  40202: OutcomeReasonCodes.RATE_LIMITED,
  40203: OutcomeReasonCodes.BILLING,
  40205: OutcomeReasonCodes.BILLING,
  40206: OutcomeReasonCodes.BILLING,
  40207: OutcomeReasonCodes.PERMISSION_MISSING,
  40209: OutcomeReasonCodes.RATE_LIMITED,
  40210: OutcomeReasonCodes.BILLING,
  40501: OutcomeReasonCodes.VALIDATION,
  40502: OutcomeReasonCodes.VALIDATION,
  40503: OutcomeReasonCodes.VALIDATION,
  40506: OutcomeReasonCodes.VALIDATION,
}

/** Receipts carry either an HTTP transport status or a DataForSEO API status code. */
function outcomeReasonForStatusCode(statusCode: number | null | undefined): OutcomeReasonCode {
  if (typeof statusCode !== 'number' || !Number.isFinite(statusCode)) return OutcomeReasonCodes.UNKNOWN
  if (statusCode >= 10_000) return DATAFORSEO_REASONS[statusCode] ?? OutcomeReasonCodes.UNKNOWN
  if (statusCode === 401) return OutcomeReasonCodes.INVALID_CREDENTIALS
  if (statusCode === 402) return OutcomeReasonCodes.BILLING
  if (statusCode === 403) return OutcomeReasonCodes.PERMISSION_MISSING
  if (statusCode === 429) return OutcomeReasonCodes.RATE_LIMITED
  if (statusCode >= 500 && statusCode < 600) return OutcomeReasonCodes.HTTP_5XX
  if (statusCode >= 400 && statusCode < 500) return OutcomeReasonCodes.HTTP_4XX
  return OutcomeReasonCodes.UNKNOWN
}

function failureReasonOf(failedTasks: readonly SeoOutcomeTask[]): OutcomeReasonCode {
  for (const task of [...failedTasks].sort((left, right) => compareText(left.id, right.id))) {
    for (const receipt of task.receipts ?? []) {
      if (typeof receipt.statusCode !== 'number' || !Number.isFinite(receipt.statusCode)) continue
      const mapped = outcomeReasonForStatusCode(receipt.statusCode)
      if (mapped !== OutcomeReasonCodes.UNKNOWN) return mapped
    }
  }
  return OutcomeReasonCodes.UNKNOWN
}

function jobDurationBucket(job: SeoOutcomeJob): FeatureCompletedProperties['durationBucket'] {
  if (!job.finishedAt) return undefined
  const started = job.startedAt ?? job.createdAt
  if (!started) return undefined
  const startedAt = Date.parse(started)
  const finishedAt = Date.parse(job.finishedAt)
  if (!Number.isFinite(startedAt) || !Number.isFinite(finishedAt)) return undefined
  return bucketDuration(finishedAt - startedAt)
}

/**
 * The `feature.completed` properties of a terminal SEO refresh, or null while
 * it is still queued, running or awaiting reconciliation. Pure: callers pass
 * the rows they read.
 */
export function buildSeoOutcome(input: SeoOutcomeInput): FeatureCompletedProperties | null
export function buildSeoOutcome(job: SeoOutcomeJob, tasks?: readonly SeoOutcomeTask[], run?: SeoOutcomeRun | string | null): FeatureCompletedProperties | null
export function buildSeoOutcome(
  inputOrJob: SeoOutcomeInput | SeoOutcomeJob,
  tasksArg?: readonly SeoOutcomeTask[],
  runArg?: SeoOutcomeRun | string | null,
): FeatureCompletedProperties | null {
  const input: SeoOutcomeInput = 'job' in inputOrJob
    ? inputOrJob
    : {
        job: inputOrJob,
        tasks: tasksArg,
        run: typeof runArg === 'string' ? { trigger: runArg } : runArg,
      }
  const mapped = OUTCOME_STATUS_BY_SEO_STATUS[input.job.status]
  if (!mapped) return null
  const allTasks = (input.tasks ?? []).map(task => ({ ...task, retryOf: task.retryOf ?? null }))
  const tasks = currentSeoTasks(allTasks)
  const failedTasks = tasks.filter(task => task.status === SeoRunStatuses.failed)
  // A reconciliation that marks the last task failed leaves the job cancelled
  // (cancelRequested was set when reconciliation was required); report it as failed.
  const status = mapped === OutcomeStatuses.cancelled && failedTasks.length > 0
    ? OutcomeStatuses.failed
    : mapped
  const counts: Record<string, number> = { targets: tasks.length }
  if (failedTasks.length > 0) counts.failures = failedTasks.length
  // Every attempt is charged, including a failed first attempt replaced by a retry.
  const costMicros = allTasks.reduce((sum, task) => sum + (typeof task.actualMicros === 'number' && Number.isFinite(task.actualMicros) ? task.actualMicros : 0), 0)
  if (Number.isSafeInteger(costMicros) && costMicros > 0) counts.costMicros = costMicros

  const reconciled = allTasks.some(task => task.reconciliation != null)
  const reasonCode = status === OutcomeStatuses.succeeded
    ? undefined
    : input.reasonOverride
      ?? (status === OutcomeStatuses.cancelled
        ? (reconciled ? OutcomeReasonCodes.UNKNOWN : OutcomeReasonCodes.CANCELLED_BY_USER)
        : status === OutcomeStatuses.partial && failedTasks.length === 0 && input.job.cancelRequested && !reconciled
          ? OutcomeReasonCodes.CANCELLED_BY_USER
          : failureReasonOf(failedTasks))
  const trigger = input.run?.trigger ?? input.trigger
  const origin: Pick<FeatureCompletedProperties, 'trigger' | 'surface'> = trigger === RunTriggers.scheduled
    ? { trigger: OutcomeTriggers.scheduled, surface: OutcomeSurfaces.system }
    : trigger === RunTriggers.manual
      ? { trigger: OutcomeTriggers.manual }
      : {}
  const durationBucket = jobDurationBucket(input.job)
  return {
    feature: FeatureNames.seo,
    operation: 'sync',
    status,
    ...origin,
    ...(reasonCode ? { reasonCode } : {}),
    ...(durationBucket ? { durationBucket } : {}),
    counts,
  }
}

/** Read a job's rows and build its terminal outcome. */
export function readSeoOutcome(
  db: DatabaseClient,
  jobId: string,
  options: { reasonOverride?: OutcomeReasonCode } = {},
): FeatureCompletedProperties | null {
  const job = db.select().from(seoJobs).where(eq(seoJobs.id, jobId)).get()
  if (!job) return null
  const run = job.runId
    ? db.select({ trigger: runs.trigger }).from(runs).where(eq(runs.id, job.runId)).get()
    : undefined
  const tasks = db.select().from(seoTasks).where(eq(seoTasks.jobId, jobId)).all()
  return buildSeoOutcome({ job, tasks, run, ...(options.reasonOverride ? { reasonOverride: options.reasonOverride } : {}) })
}

const claimedOutcomes = new Set<string>()

/**
 * Claim the one telemetry outcome for a terminal SEO job. Route handlers and
 * the dispatch runtime both observe job completion; this keeps one event.
 */
export function claimSeoOutcome(jobId: string): boolean {
  if (claimedOutcomes.has(jobId)) return false
  claimedOutcomes.add(jobId)
  if (claimedOutcomes.size > 2000) {
    const oldest = claimedOutcomes.values().next().value
    if (oldest !== undefined) claimedOutcomes.delete(oldest)
  }
  return true
}

/** Tests that reuse a job id across cases stand in for a fresh process. */
export function resetSeoOutcomeClaimsForTest(): void {
  claimedOutcomes.clear()
}

const SEO_FAILURE_REASONS: Readonly<Record<string, OutcomeReasonCode>> = {
  'seo-budget-exhausted': OutcomeReasonCodes.QUOTA_EXCEEDED,
  SEO_BUDGET_EXHAUSTED: OutcomeReasonCodes.QUOTA_EXCEEDED,
  'seo-run-cost-cap': OutcomeReasonCodes.VALIDATION,
  SEO_RUN_COST_CAP_EXCEEDED: OutcomeReasonCodes.VALIDATION,
  'seo-estimate-unusable': OutcomeReasonCodes.VALIDATION,
  SEO_ESTIMATE_UNUSABLE: OutcomeReasonCodes.VALIDATION,
  'seo-nothing-to-fetch': OutcomeReasonCodes.VALIDATION,
  SEO_NOTHING_TO_FETCH: OutcomeReasonCodes.VALIDATION,
  'seo-plan-revision-stale': OutcomeReasonCodes.VALIDATION,
  SEO_PLAN_REVISION_STALE: OutcomeReasonCodes.VALIDATION,
  'seo-reconciliation-required': OutcomeReasonCodes.OPERATION_IN_PROGRESS,
  SEO_RECONCILIATION_REQUIRED: OutcomeReasonCodes.OPERATION_IN_PROGRESS,
  MISSING_DEPENDENCY: OutcomeReasonCodes.NOT_CONNECTED,
}

/** A known SEO refusal as an outcome reason; undefined falls back to the shared classifier. */
export function seoFailureReason(err: unknown): OutcomeReasonCode | undefined {
  if (!err || typeof err !== 'object') return undefined
  const { code, details } = err as { code?: unknown; details?: { reason?: unknown } }
  if (details && typeof details.reason === 'string') {
    const mapped = SEO_FAILURE_REASONS[details.reason]
    if (mapped) return mapped
  }
  return typeof code === 'string' ? SEO_FAILURE_REASONS[code] : undefined
}
