import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { credentialFailure } from '@canonry/canonry-api-routes'
import { runs, type DatabaseClient } from '@canonry/canonry-db'
import { BingApiError } from '@canonry/canonry-integration-bing'
import { GoogleApiError, GoogleAuthError } from '@canonry/canonry-integration-google'
import {
  bingSignInOutcome,
  OutcomeReasonCodes,
  OutcomeStatuses,
  OutcomeSurfaces,
  OutcomeTriggers,
  RunStatuses,
  RunTriggers,
  describeError,
  serializeRunError,
  type RunKind,
  type RunStatus,
  type FeatureCompletedProperties,
  type FeatureName,
  type FeatureOperation,
  type OutcomeCountKey,
  type OutcomeDiagnostics,
  type OutcomeOperationKind,
  type OutcomeReasonCode,
  type OutcomeStatus,
  type OutcomeSurface,
  type OutcomeTrigger,
} from '@canonry/canonry-contracts'
import { currentOutcomeOrigin, outcomeFailure, startOutcomeTimer, trackFeatureCompleted } from './outcome-telemetry.js'
import { createLogger } from './logger.js'
import { syncRunInState } from './sync-claim.js'

const log = createLogger('RunOutcome')

/** Who started a run: the request that queued it, or the server itself. */
interface OutcomeOrigin {
  trigger?: OutcomeTrigger
  surface?: OutcomeSurface
  agent?: string
}

/** A run's result as reported: a status, a reason and counts, never names, ids or messages. */
export interface RunOutcome {
  operationKind?: OutcomeOperationKind
  diagnostics?: OutcomeDiagnostics
  status: OutcomeStatus
  reasonCode?: OutcomeReasonCode
  errorName?: string
  provider?: FeatureCompletedProperties['provider']
  modelProvider?: FeatureCompletedProperties['modelProvider']
  model?: FeatureCompletedProperties['model']
  counts?: Partial<Record<OutcomeCountKey, number>>
}

function storedRunTrigger(db: DatabaseClient, runId: string): string | undefined {
  const row = db.select({ trigger: runs.trigger }).from(runs).where(eq(runs.id, runId)).get()
  return typeof row?.trigger === 'string' ? row.trigger : undefined
}

/** A run the server queued itself (a schedule, a chained refresh) is scheduled; any other run is what its request said. */
function runOrigin(storedTrigger: string | undefined, requested: OutcomeOrigin | undefined): OutcomeOrigin {
  if (storedTrigger === RunTriggers.scheduled) return { trigger: OutcomeTriggers.scheduled, surface: OutcomeSurfaces.system }
  if (requested) return requested
  return storedTrigger === RunTriggers.manual ? { trigger: OutcomeTriggers.manual } : {}
}

function compactCounts(counts: RunOutcome['counts']): Record<string, number> | undefined {
  const entries = Object.entries(counts ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === 'number')
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

/**
 * Start reporting one run as `feature.completed`. Call it before the run's first await, while the
 * request that queued it is still active. The returned function never throws.
 */
export function startRunOutcome<F extends FeatureName>(
  db: DatabaseClient,
  runId: string,
  feature: F,
  operation: FeatureOperation<F>,
): (outcome: RunOutcome) => void {
  const requested = currentOutcomeOrigin()
  const elapsed = startOutcomeTimer()
  const operationId = randomUUID()
  log.info('started', { operationId, runId, feature, operation })
  return (outcome) => {
    try {
      log.info('completed', { operationId, runId, feature, operation, status: outcome.status })
      trackFeatureCompleted({
        feature,
        operation,
        operationId,
        operationKind: outcome.operationKind,
        diagnostics: outcome.diagnostics,
        ...runOrigin(storedRunTrigger(db, runId), requested),
        status: outcome.status,
        reasonCode: outcome.reasonCode,
        errorName: outcome.errorName,
        ...(outcome.provider ? { provider: outcome.provider } : {}),
        ...(outcome.modelProvider ? { modelProvider: outcome.modelProvider } : {}),
        ...(outcome.model ? { model: outcome.model } : {}),
        durationBucket: elapsed(),
        counts: compactCounts(outcome.counts),
      })
    } catch {
      // Telemetry must never change a run's result.
    }
  }
}

/**
 * A claimed sync found its run no longer running: a caller cancelled it, or
 * deleted it with its project. Report that as the sync's one outcome, as the
 * routes report a cancelled sync, and resolve the worker's result: it stored
 * nothing more. Call it at each point the worker stops after its claim.
 */
export function syncStopped(reportOutcome: (outcome: RunOutcome) => void): false {
  reportOutcome({ status: OutcomeStatuses.cancelled, reasonCode: OutcomeReasonCodes.CANCELLED_BY_USER })
  return false
}

/**
 * How a sync ends, from the parts it read and the parts it missed (failed, put off, or past a budget). A part
 * read halfway is both, and one with nothing to read is neither. A `partial` run counts as a success: it ends a
 * failure streak and is the last success. So a sync that read nothing never ends as one.
 */
export function syncFinalStatus(read: number, missed: number): Extract<RunStatus, 'completed' | 'partial' | 'failed'> {
  if (missed === 0) return RunStatuses.completed
  return read === 0 ? RunStatuses.failed : RunStatuses.partial
}

/** Report a queued run that the server could not start. Call it from the callback that was asked to start it. */
export function reportUnstartedRun<F extends FeatureName>(
  db: DatabaseClient,
  runId: string,
  projectId: string,
  kind: RunKind,
  feature: F,
  operation: FeatureOperation<F>,
  reasonCode: OutcomeReasonCode,
  message: string,
): void {
  const finished = db.update(runs)
    .set({ status: RunStatuses.failed, error: serializeRunError({ message }), finishedAt: new Date().toISOString() })
    .where(syncRunInState(runId, projectId, kind, RunStatuses.queued)).run()
  if (finished.changes !== 1) return
  startRunOutcome(db, runId, feature, operation)({ status: OutcomeStatuses.failed, reasonCode })
}

/**
 * A scheduled GBP or Ads handoff that threw before its worker claimed the run
 * left the run queued, and a queued run blocks every later sync of its kind.
 * Fail it; a run the worker already claimed is the worker's to finish.
 */
export function failUnclaimedRun<F extends FeatureName>(
  db: DatabaseClient,
  runId: string,
  projectId: string,
  kind: RunKind,
  feature: F,
  operation: FeatureOperation<F>,
  err: unknown,
): void {
  try {
    reportUnstartedRun(db, runId, projectId, kind, feature, operation, runFailure(err).reasonCode, describeError(err))
  } catch (cleanup) {
    // The fault that stopped the handoff can stop this write too. Never throw
    // from the handler that caught the first one.
    log.error('unclaimed-run.cleanup-failed', { runId, kind, error: describeError(cleanup) })
  }
}

const knownReasons = new WeakMap<object, OutcomeReasonCode>()

/** Attach the reason a precondition failed to the error it throws. The error itself is unchanged. */
export function withOutcomeReason<E extends object>(err: E, reasonCode: OutcomeReasonCode): E {
  knownReasons.set(err, reasonCode)
  return err
}

/** The failure half of a run outcome: a reason attached at the throw site wins over the classifier. */
export function runFailure(err: unknown, fallback?: OutcomeReasonCode): { reasonCode: OutcomeReasonCode; errorName?: string } {
  const known = typeof err === 'object' && err !== null ? knownReasons.get(err) : undefined
  return outcomeFailure(err, known ?? fallback)
}

/** A Bing run failure: a sign-in that cannot be used names its own reason, and a throttle can arrive as a 400. */
export function bingRunFailure(err: unknown): { reasonCode: OutcomeReasonCode; errorName?: string } {
  const throttled = err instanceof BingApiError && err.isThrottle
  return runFailure(err, bingSignInOutcome(err) ?? (throttled ? OutcomeReasonCodes.RATE_LIMITED : undefined))
}

/** A Google run failure: a failed token refresh is a revoked grant, and a 404 from Search Console a property that is gone. */
export function googleRunFailure(err: unknown): { reasonCode: OutcomeReasonCode; errorName?: string } {
  if (err instanceof GoogleAuthError) return credentialFailure(err)
  return runFailure(err, err instanceof GoogleApiError && err.status === 404 ? OutcomeReasonCodes.PROPERTY_NOT_FOUND : undefined)
}
