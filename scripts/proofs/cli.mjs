import { ReviewDeliveryStates as State } from '../../packages/contracts/src/notification.ts'
import { RunKinds, RunStatuses, RunTriggers } from '../../packages/contracts/src/run.ts'
import { RunFillStatuses } from '../../packages/contracts/src/run-fill.ts'
import { AgentTrustLevels, BrowserAgentRequestKinds } from '../../packages/contracts/src/traffic.ts'

function rule(file, name, ensures, options = {}) {
  return { file: 'packages/canonry/src/' + file + '.ts', name, ensures, ...options }
}

const losses = '(failed > 0 || shortfall > 0 || skipped > 0)'
const progress = '(previousDelay === undefined || (status !== null && status !== previousStatus))'

export const cliRules = [
  rule('cli-error', 'httpExitCode', [
    '(outcome === 1) === (status < 500)',
    '(outcome === 2) === (status >= 500)',
  ], { output: 'number', constants: ['EXIT_USER_ERROR', 'EXIT_SYSTEM_ERROR'] }),
  rule('job-runner', 'releasableBatchQuota', [
    'outcome >= 0',
    '(outcome === 0) === (released >= reserved || released >= unbilled)',
    'outcome > 0 ? released + outcome === (reserved < unbilled ? reserved : unbilled) : true',
  ]),
  rule('job-runner', 'batchPlacement', [
    '(outcome === "sync") === (maxBytes - lineBytes < 15)',
    '(outcome === "append") === (maxBytes - lineBytes >= 15 && (count <= 0 || (count < maxRequests && maxBytes - bytes > lineBytes)))',
    '(outcome === "split") === (maxBytes - lineBytes >= 15 && count > 0 && (count >= maxRequests || maxBytes - bytes <= lineBytes))',
  ], { constants: ['BATCH_ENVELOPE_BYTES'] }),
  rule('job-runner', 'sweepFinalStatus', [
    '(outcome === "completed") === !' + losses,
    '(outcome === "failed") === (inserted === 0 && ' + losses + ')',
    '(outcome === "partial") === (inserted !== 0 && ' + losses + ')',
  ], { bindings: { RunStatuses } }),
  rule('run-coordinator', 'runCompletionPolicy', [
    'outcome.probe === (trigger === "probe")',
    'outcome.recordAnswers === (trigger !== "probe" && kind === "answer-visibility" && (status === "completed" || status === "partial"))',
    'outcome.wakeSentiment === (outcome.recordAnswers && status === "completed")',
  ], { output: 'RunCompletionPolicy', bindings: { RunKinds, RunStatuses, RunTriggers }, strings: ['RunKind'] }),
  rule('provider-batch-poller', 'nextBatchPollDelay', [
    'outcome <= 600000',
    progress + ' ? outcome === 30000 : true',
    'previousDelay !== undefined && !' + progress + ' ? outcome === (previousDelay >= 300000 ? 600000 : previousDelay + previousDelay) : true',
  ], { constants: ['PROVIDER_BATCH_POLL_INITIAL_MS', 'PROVIDER_BATCH_POLL_MAX_MS'], strings: ['ProviderBatchPollStatus'] }),
  rule('provider-batch-poller', 'batchDeadlineAction', [
    '(outcome === "cancel") === (cancelledAt === null && now >= deadline)',
    '(outcome === "abandon") === (cancelledAt !== null && now - cancelledAt >= 3600000)',
    '(outcome === "wait") === (cancelledAt === null ? now < deadline : now - cancelledAt < 3600000)',
  ], { constants: ['PROVIDER_BATCH_CANCEL_GRACE_MS'] }),
  rule('provider-batch-poller', 'batchReadExpired', [
    '!outcome === ((expires === null || expires > now) && now - deadline < 3600000)',
  ], { constants: ['PROVIDER_BATCH_CANCEL_GRACE_MS'] }),
  rule('scheduler', 'gbpRetryExpired', [
    '!outcome === (ageMs < 600000 && nextOccurrence - now > 60000)',
  ], { constants: ['GBP_START_RETRY_WINDOW_MS', 'GBP_START_RETRY_MS'] }),
  rule('scheduler', 'cronTickAction', [
    '(outcome !== "discard") === ((first === undefined || first <= instant) && (previous === undefined || previous < instant))',
    '(outcome === "remember") === (outcome !== "discard" && instant === caughtUp)',
    '(outcome === "fire") === (outcome !== "discard" && instant !== caughtUp)',
  ]),
  rule('notifier', 'doctorHealthEvent', [
    '(outcome === "health.recovered") === (status === "ok" && previous !== undefined && previous !== "ok")',
    '(outcome === "health.degraded") === (status !== "ok" && (previous === undefined || previous === "ok" || worsened || (added === null ? headlineChanged : added > 0)))',
    'outcome === null || outcome === "health.recovered" || outcome === "health.degraded"',
  ], { output: 'string | null' }),
  rule('notifier', 'urgentDoctorEvent', [
    '(outcome === "health.urgent") === (added > 0)',
    '(outcome === "health.urgent-resolved") === (added <= 0 && cleared > 0 && open === 0)',
    '(outcome === null) === (added <= 0 && (cleared <= 0 || open !== 0))',
  ], { output: 'string | null' }),
  rule('notifier', 'receivesHealthEvent', [
    'event === "health.urgent" || event === "health.urgent-resolved" ? outcome === (listed !== undefined && event in listed) : true',
    'event !== "health.urgent" && event !== "health.urgent-resolved" ? !outcome === (listed !== undefined && !(event in listed) && exists(e:string, e in listed && e in ["health.urgent", "health.urgent-resolved"])) : true',
  ], { strings: ['GeneralHealthEvent | UrgentHealthEvent'], constants: ['URGENT_HEALTH_EVENTS'] }),
  rule('notifier', 'insightMagnitudeChanged', [
    'current === null || previous === null || previous === undefined ? !outcome : outcome === (current > previous + 20 || previous > current + 20)',
  ], { constants: ['MATERIAL_MAGNITUDE_DELTA'] }),
  rule('notifier', 'isNews', [
    'was === undefined ? outcome : !outcome === (was.rank > now.rank || (was.rank === now.rank && was.code === now.code))',
  ]),
  rule('notifier', 'livenessObservation', [
    '!failed ? outcome.failures === 0 : true',
    'failed && gapMs !== null && gapMs >= 240000 && gapMs <= 2700000 ? outcome.failures - previous === 1 : true',
    'failed && (gapMs === null || gapMs < 240000 || gapMs > 2700000) ? outcome.failures === 1 : true',
    'outcome.confirmed === (failed && previous >= 1 && gapMs !== null && gapMs >= 240000 && gapMs <= 2700000)',
  ], { output: 'LivenessObservation', constants: ['SITE_LIVENESS_MIN_PASS_GAP_MS', 'SITE_LIVENESS_MAX_PASS_GAP_MS', 'SITE_LIVENESS_FAILURES_TO_PAGE'] }),
  rule('notifier', 'livenessEvent', [
    '(outcome === "health.degraded") === (confirmed && !paged)',
    '(outcome === "health.recovered") === (status === "ok" && paged)',
    '(outcome === null) === (paged ? status !== "ok" : !confirmed)',
  ], { output: 'string | null' }),
  rule('review-webhook-delivery', 'reviewDeliveryState', [
    '(outcome === "sent") === (status >= 200 && status < 300)',
    '(outcome === "uncertain") === (status === 0 && !(signed || requestSent === false))',
    '(outcome === "pending") === (outcome !== "sent" && outcome !== "uncertain" && !refused && attempts < 10)',
    '(outcome === "failed") === (outcome !== "sent" && outcome !== "uncertain" && (refused || attempts >= 10))',
  ], { constants: ['REVIEW_DELIVERY_MAX_ATTEMPTS'], bindings: { State } }),
  rule('job-runner', 'fillFinalStatus', [
    '(outcome === "completed") === (planned && readable && missing === 0 && !unbound)',
    '(outcome === "partial") === (outcome !== "completed" && filled > 0)',
    '(outcome === "failed") === (outcome !== "completed" && filled <= 0)',
  ], { bindings: { RunFillStatuses } }),
  rule('sentiment-worker', 'providerRefusal', [
    'code === "provider-rate-limit" || code === "provider-authorization" ? outcome === code : outcome === null',
  ], { output: 'string | null' }),
  rule('sentiment-worker', 'sentimentClaimLimit', [
    'outcome >= 0',
    '(outcome === 0) === (tokens >= limits.maxInputTokensPerMinute || requests >= limits.maxRequestsPerMinute || (!probe && limits.maxConcurrency <= 0))',
    'probe ? outcome <= 1 : true',
    'outcome > 0 ? requests + outcome <= limits.maxRequestsPerMinute : true',
    'outcome > 0 && !probe ? outcome <= limits.maxConcurrency : true',
    'outcome > 0 && !probe ? requests + outcome === limits.maxRequestsPerMinute || outcome === limits.maxConcurrency : true',
  ]),
  rule('sentiment-worker', 'sentimentBudgetRefusal', [
    '(outcome === "INPUT_EXCEEDS_INSTALL_TOKEN_BUDGET") === (estimate > maxTokens)',
    '(outcome === "ATTEMPT_BUDGET_EXHAUSTED") === (estimate <= maxTokens && attempts >= start + maxAttempts)',
    '(outcome === null) === (estimate <= maxTokens && attempts < start + maxAttempts)',
  ], { output: 'string | null' }),
  rule('provider-execution-gate', 'hasProviderCapacity', [
    '!outcome === (queued <= 0 || (running >= limit && running >= 1))',
  ]),
  rule('refresh-queue', 'canCoalesceRefresh', [
    '(receipt.finishedAt !== null && receipt.finishedAt !== "") ? !outcome : outcome === (receipt.scheduleId === id && receipt.scheduleVersion === version && receipt.revision === revision)',
  ]),
  rule('commands/analytics', 'citationDenominator', [
    'measured === undefined ? outcome === total : outcome === measured',
  ]),
  rule('execute-site-audit', 'isDeadLinkCheck', [
    '!outcome === (page.state === "discovered" || page.state === "robots-blocked" || (page.state === "fetch-error" && page.statusCode === null))',
  ]),
  rule('commands/traffic', 'uncountedBrowserAgentRequestKind', [
    '(outcome === null) === (kind === undefined || kind === "page" || trust === "likely_fake")',
    'outcome !== null ? outcome === kind : true',
  ], { strings: ['BrowserAgentRequestKind', 'AgentTrust'], bindings: { AgentTrustLevels, BrowserAgentRequestKinds }, output: 'string | null' }),
]
