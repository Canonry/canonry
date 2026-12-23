import { parseSignature } from './translate.mjs'

function rule(file, name, ensures, options = {}) {
  return { file: 'packages/canonry/src/' + file + '.ts', ...parseSignature(name), ensures, ...options }
}

const losses = '(failed > 0 || shortfall > 0 || skipped > 0)'
const progress = '(previousDelay === undefined || (status !== null && status !== previousStatus))'

export const cliRules = [
  rule('cli-error', 'httpExitCode(status)', [
    '(outcome === 1) === (status < 500)',
    '(outcome === 2) === (status >= 500)',
  ], { output: 'number' }),
  rule('job-runner', 'releasableBatchQuota(unbilled, reserved, released)', [
    'outcome >= 0',
    '(outcome === 0) === (released >= reserved || released >= unbilled)',
    'outcome > 0 ? released + outcome === (reserved < unbilled ? reserved : unbilled) : true',
  ]),
  rule('job-runner', 'batchPlacement(count, bytes, lineBytes, maxRequests, maxBytes)', [
    '(outcome === "sync") === (maxBytes - lineBytes < 15)',
    '(outcome === "append") === (maxBytes - lineBytes >= 15 && (count <= 0 || (count < maxRequests && maxBytes - bytes > lineBytes)))',
    '(outcome === "split") === (maxBytes - lineBytes >= 15 && count > 0 && (count >= maxRequests || maxBytes - bytes <= lineBytes))',
  ], ),
  rule('job-runner', 'sweepFinalStatus(inserted, failed, shortfall, skipped)', [
    '(outcome === "completed") === !' + losses,
    '(outcome === "failed") === (inserted === 0 && ' + losses + ')',
    '(outcome === "partial") === (inserted !== 0 && ' + losses + ')',
  ], ),
  rule('run-coordinator', 'runCompletionPolicy(kind, trigger, status)', [
    'outcome.probe === (trigger === "probe")',
    'outcome.recordAnswers === (trigger !== "probe" && kind === "answer-visibility" && (status === "completed" || status === "partial"))',
    'outcome.wakeSentiment === (outcome.recordAnswers && status === "completed")',
  ], { output: 'RunCompletionPolicy', strings: ['RunKind'] }),
  // What a sync had nothing to read for is in neither count, so it cannot turn a total failure into a partial run.
  rule('sync-outcome', 'syncFinalStatus(read, missed)', [
    '(outcome === "completed") === (missed === 0)',
    '(outcome === "partial") === (missed !== 0 && read !== 0)',
    '(outcome === "failed") === (missed !== 0 && read === 0)',
  ]),
  // After either end no later call of the run can work, so it makes none.
  rule('bing-sync', 'syncIsOver(stopped, signInUnusable)', ['outcome === (stopped || signInUnusable)']),
  // Refused settings count only when nothing was read: then they are the whole site, not the owner's few.
  rule('bing-sync', 'unreadSettings(answered, failed, all)', [
    'answered === 0 ? outcome === all : outcome === failed',
  ], { output: 'number' }),
  rule('bing-inspect-sitemap', 'inspectionIsOver(throttled, signInUnusable)', ['outcome === (throttled || signInUnusable)']),
  rule('provider-batch-poller', 'nextBatchPollDelay(previousDelay, previousStatus, status)', [
    'outcome <= 600000',
    progress + ' ? outcome === 30000 : true',
    'previousDelay !== undefined && !' + progress + ' ? outcome === (previousDelay >= 300000 ? 600000 : previousDelay + previousDelay) : true',
  ], { strings: ['ProviderBatchPollStatus'] }),
  rule('provider-batch-poller', 'batchDeadlineAction(now, deadline, cancelledAt)', [
    '(outcome === "cancel") === (cancelledAt === null && now >= deadline)',
    '(outcome === "abandon") === (cancelledAt !== null && now - cancelledAt >= 3600000)',
    '(outcome === "wait") === (cancelledAt === null ? now < deadline : now - cancelledAt < 3600000)',
  ], ),
  rule('provider-batch-poller', 'batchReadExpired(now, expires, deadline)', [
    '!outcome === ((expires === null || expires > now) && now - deadline < 3600000)',
  ], ),
  rule('scheduler', 'gbpRetryExpired(ageMs, now, nextOccurrence)', [
    '!outcome === (ageMs < 600000 && nextOccurrence - now > 60000)',
  ], ),
  rule('scheduler', 'cronTickAction(instant, previous, first, caughtUp)', [
    '(outcome !== "discard") === ((first === undefined || first <= instant) && (previous === undefined || previous < instant))',
    '(outcome === "remember") === (outcome !== "discard" && instant === caughtUp)',
    '(outcome === "fire") === (outcome !== "discard" && instant !== caughtUp)',
  ]),
  rule('notifier', 'doctorHealthEvent(status, previous, worsened, headlineChanged, added)', [
    '(outcome === "health.recovered") === (status === "ok" && previous !== undefined && previous !== "ok")',
    '(outcome === "health.degraded") === (status !== "ok" && (previous === undefined || previous === "ok" || worsened || (added === null ? headlineChanged : added > 0)))',
    'outcome === null || outcome === "health.recovered" || outcome === "health.degraded"',
  ], { output: 'string | null' }),
  rule('notifier', 'earlierProblem(failing, ownCause, superseded, scheduleOff, skipped)', [
    // Failing under another code, or hidden under a failing cause: nobody fixed it and it is still a problem.
    '(outcome === "open") === (failing || (superseded && !ownCause))',
    '(outcome === "schedule-off") === (scheduleOff && !failing && !superseded && !ownCause)',
    // Skipped for any other reason, so nothing graded it.
    '(outcome === "unknown") === (skipped && !failing && !superseded && !scheduleOff)',
    // Nothing sets one with its own cause aside, so its check standing aside means it is gone.
    '(outcome === "cleared") === (!failing && (superseded || scheduleOff ? ownCause : !skipped))',
  ]),
  rule('notifier', 'urgentDoctorEvent(added, cleared, open)', [
    '(outcome === "health.urgent") === (added > 0)',
    '(outcome === "health.urgent-resolved") === (added <= 0 && cleared > 0 && open === 0)',
    '(outcome === null) === (added <= 0 && (cleared <= 0 || open !== 0))',
  ], { output: 'string | null' }),
  rule('notifier', 'receivesHealthEvent(listed, event)', [
    'event === "health.urgent" || event === "health.urgent-resolved" ? outcome === (listed !== undefined && event in listed) : true',
    'event !== "health.urgent" && event !== "health.urgent-resolved" ? !outcome === (listed !== undefined && !(event in listed) && exists(e:string, e in listed && e in ["health.urgent", "health.urgent-resolved"])) : true',
  ], { strings: ['GeneralHealthEvent | UrgentHealthEvent'] }),
  rule('notifier', 'insightMagnitudeChanged(current, previous)', [
    'current === null || previous === null || previous === undefined ? !outcome : outcome === (current > previous + 20 || previous > current + 20)',
  ], ),
  rule('notifier', 'isNews(now, was)', [
    'was === undefined ? outcome : !outcome === (was.rank > now.rank || (was.rank === now.rank && was.code === now.code))',
  ]),
  rule('notifier', 'livenessObservation(failed, previous, gapMs)', [
    '!failed ? outcome.failures === 0 : true',
    'failed && gapMs !== null && gapMs >= 240000 && gapMs <= 2700000 ? outcome.failures - previous === 1 : true',
    'failed && (gapMs === null || gapMs < 240000 || gapMs > 2700000) ? outcome.failures === 1 : true',
    'outcome.confirmed === (failed && previous >= 1 && gapMs !== null && gapMs >= 240000 && gapMs <= 2700000)',
  ], { output: 'LivenessObservation' }),
  rule('notifier', 'livenessEvent(status, confirmed, paged)', [
    '(outcome === "health.degraded") === (confirmed && !paged)',
    '(outcome === "health.recovered") === (status === "ok" && paged)',
    '(outcome === null) === (paged ? status !== "ok" : !confirmed)',
  ], { output: 'string | null' }),
  rule('review-webhook-delivery', 'reviewDeliveryState(status, requestSent, signed, refused, attempts)', [
    '(outcome === "sent") === (status >= 200 && status < 300)',
    '(outcome === "uncertain") === (status === 0 && !(signed || requestSent === false))',
    '(outcome === "pending") === (outcome !== "sent" && outcome !== "uncertain" && !refused && attempts < 10)',
    '(outcome === "failed") === (outcome !== "sent" && outcome !== "uncertain" && (refused || attempts >= 10))',
  ], ),
  rule('job-runner', 'fillFinalStatus(planned, readable, missing, unbound, filled)', [
    '(outcome === "completed") === (planned && readable && missing === 0 && !unbound)',
    '(outcome === "partial") === (outcome !== "completed" && filled > 0)',
    '(outcome === "failed") === (outcome !== "completed" && filled <= 0)',
  ], ),
  rule('sentiment-worker', 'providerRefusal(code)', [
    'code === "provider-rate-limit" || code === "provider-authorization" ? outcome === code : outcome === null',
  ], { output: 'string | null' }),
  rule('sentiment-worker', 'sentimentClaimLimit(probe, limits, requests, tokens)', [
    'outcome >= 0',
    '(outcome === 0) === (tokens >= limits.maxInputTokensPerMinute || requests >= limits.maxRequestsPerMinute || (!probe && limits.maxConcurrency <= 0))',
    'probe ? outcome <= 1 : true',
    'outcome > 0 ? requests + outcome <= limits.maxRequestsPerMinute : true',
    'outcome > 0 && !probe ? outcome <= limits.maxConcurrency : true',
    'outcome > 0 && !probe ? requests + outcome === limits.maxRequestsPerMinute || outcome === limits.maxConcurrency : true',
  ]),
  rule('sentiment-worker', 'sentimentBudgetRefusal(estimate, maxTokens, attempts, start, maxAttempts)', [
    '(outcome === "INPUT_EXCEEDS_INSTALL_TOKEN_BUDGET") === (estimate > maxTokens)',
    '(outcome === "ATTEMPT_BUDGET_EXHAUSTED") === (estimate <= maxTokens && attempts >= start + maxAttempts)',
    '(outcome === null) === (estimate <= maxTokens && attempts < start + maxAttempts)',
  ], { output: 'string | null' }),
  rule('provider-execution-gate', 'hasProviderCapacity(queued, running, limit)', [
    '!outcome === (queued <= 0 || (running >= limit && running >= 1))',
  ]),
  rule('refresh-queue', 'canCoalesceRefresh(receipt, id, version, revision)', [
    '(receipt.finishedAt !== null && receipt.finishedAt !== "") ? !outcome : outcome === (receipt.scheduleId === id && receipt.scheduleVersion === version && receipt.revision === revision)',
  ]),
  rule('commands/analytics', 'citationDenominator(total, measured)', [
    'measured === undefined ? outcome === total : outcome === measured',
  ]),
  rule('execute-site-audit', 'isDeadLinkCheck(page)', [
    '!outcome === (page.state === "discovered" || page.state === "robots-blocked" || (page.state === "fetch-error" && page.statusCode === null))',
  ]),
  rule('commands/traffic', 'uncountedBrowserAgentRequestKind(kind, trust)', [
    '(outcome === null) === (kind === undefined || kind === "page" || trust === "likely_fake")',
    'outcome !== null ? outcome === kind : true',
  ], { strings: ['BrowserAgentRequestKind', 'AgentTrust'], output: 'string | null' }),
]
