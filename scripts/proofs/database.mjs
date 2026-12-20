// Contracts for the decisions made inside the repositories' transactions.
// The inputs are the selected rows, lease comparisons and validated integer
// amounts. SQLite isolation and the callers' source rows remain runtime checks.
import { RunKinds, RunStatuses, RunTriggers } from '../../packages/contracts/src/run.ts'
import { SeoAdapterOutcomes, SeoRunStatuses } from '../../packages/contracts/src/seo.ts'

const sentiment = 'packages/db/src/sentiment-repository.ts'
const seo = 'packages/db/src/seo-repository.ts'
const webflow = 'packages/db/src/webflow-snapshot-repository.ts'

function decision(file, name, ensures, options = {}) {
  return { file, name, ensures, ...options }
}

const replay = '(allowReplay && (status === "failed" || status === "canceled"))'
const rotated = '(reason === "provider-authorization" && previous !== current)'
const unresolved = '(reconciliation === "automatic" && (actual === null || collected === "unknown" || actual > reserved))'
const settled = '(!' + unresolved + ' && reconciliation !== "failed")'
const terminal = '(!input.unknown && !input.pending)'
const sameHost = '(host === null || (run.resolvedHost === null ? host === run.host : host === run.resolvedHost))'

export const databaseRules = [
  decision(sentiment, 'qualifiesForSentiment', [
    '!outcome === (trigger === "probe" || status !== "completed" || kind !== "answer-visibility")',
  ], { bindings: { RunKinds, RunStatuses, RunTriggers } }),
  decision(sentiment, 'nextSentimentBoundary', [
    'outcome.enablementEpoch >= prior.enablementEpoch',
    'outcome.enablementEpoch <= prior.enablementEpoch + 1',
    '(outcome.enablementEpoch === prior.enablementEpoch) === (!enabled || (prior.enabled && event === "configure"))',
    'event !== "resume" && outcome.enablementEpoch === prior.enablementEpoch ? outcome.completionBoundary === prior.completionBoundary : outcome.completionBoundary === sequence',
  ], { output: 'SentimentBoundary' }),
  decision(sentiment, 'activeSentimentEpoch', [
    '!outcome === (epoch !== settings.enablementEpoch || settings.installSuspended || !settings.enabled)',
  ]),
  decision(sentiment, 'sentimentReplayStatus', [
    '(outcome === "completed") === hasResult',
    '(outcome === null) === (!hasResult && !' + replay + ')',
    '(outcome === "pending") === (!hasResult && ' + replay + ' && !liveLease)',
    '(outcome === "running") === (!hasResult && ' + replay + ' && liveLease)',
  ], { output: 'string | null' }),
  decision(sentiment, 'sentimentAttemptFits', [
    'limit === undefined ? outcome : outcome === (count + 1 <= budgetStart + limit)',
  ]),
  decision(sentiment, 'sentimentDispatchFits', [
    'outcome === ((maxRequests === undefined || used.requests + 1 <= maxRequests) && (maxTokens === undefined || estimate <= maxTokens - used.tokens))',
  ]),
  decision(sentiment, 'blockedSentimentGate', [
    '(outcome === "open") === ' + rotated,
    '(outcome === "closed") === (!' + rotated + ' && waiting)',
    '(outcome === "probe") === (!' + rotated + ' && !waiting)',
  ]),
  decision(sentiment, 'sentimentBackoffStreak', [
    'prior >= 0 ? outcome >= 1 : true',
    'fresh && reason === "provider-rate-limit" ? outcome - prior === 1 : (prior >= 1 ? outcome === prior : outcome === 1)',
  ], { strings: ['SentimentDispatchBlock'] }),
  decision(sentiment, 'sentimentPauseReason', [
    'reason === "provider-rate-limit" ? (outcome === "provider-authorization") === (prior === "provider-authorization") : outcome === reason',
    'outcome === reason || outcome === "provider-authorization"',
  ], { strings: ['SentimentDispatchBlock'] }),

  decision(seo, 'countsSeoTask', [
    'retry ? (!outcome === (status === "cancelled")) : (outcome !== replaced)',
  ], { strings: ['SeoRunStatus'], bindings: { SeoRunStatuses } }),
  decision(seo, 'eligibleForSeoRetry', [
    '!outcome === (retry || cancelled || !retryable || status !== "failed")',
  ], { strings: ['SeoRunStatus'], bindings: { SeoRunStatuses } }),
  decision(seo, 'seoRunCost', [
    'task.actualMicros === null ? outcome - sum === task.reservedMicros : outcome - sum === task.actualMicros',
  ]),
  decision(seo, 'seoBudgetFits', [
    'outcome === (additional <= limit - spent - held)',
    'held >= 0 && additional >= 0 && outcome ? spent <= limit : true',
  ]),
  decision(seo, 'acceptsSeoReceipt', [
    '!outcome === (leaseOwner !== owner || reconciled || (status !== "running" && status !== "reconciliation-required"))',
  ], { strings: ['SeoRunStatus'], bindings: { SeoRunStatuses } }),
  decision(seo, 'seoSettlement', [
    'reconciliation !== "automatic" ? outcome.postCharge === (actual === null) : (!outcome.postCharge) === (actual === null || collected === "unknown")',
    '(outcome.status === "reconciliation-required") === ' + unresolved,
    '(outcome.status === "completed") === (' + settled + ' && collected === "completed")',
    '(outcome.status === "partial") === (' + settled + ' && collected === "partial")',
    'outcome.status === "reconciliation-required" || outcome.status === "completed" || outcome.status === "partial" || outcome.status === "failed"',
  ], { strings: ["SeoAdapterResult['outcome']", 'SeoRunStatus'], bindings: { SeoAdapterOutcomes, SeoRunStatuses }, output: 'SeoSettlement' }),
  decision(seo, 'seoJobStatus', [
    '(outcome === "reconciliation-required") === input.unknown',
    '(outcome === "running") === (!input.unknown && input.pending)',
    '(outcome === "completed") === (' + terminal + ' && input.allComplete)',
    '(outcome === "partial") === (' + terminal + ' && !input.allComplete && input.hasResults)',
    terminal + ' && !input.allComplete && !input.hasResults ? (input.cancelRequested ? outcome === "cancelled" : outcome === "failed") : true',
  ], { bindings: { SeoRunStatuses } }),
  decision(seo, 'seoPublicStatus', [
    'outcome !== "reconciliation-required"',
    'pending ? outcome === "running" : (status === "reconciliation-required" || outcome === status)',
    '!pending && status === "reconciliation-required" ? (hasResults ? outcome === "partial" : outcome === "failed") : true',
  ], { strings: ['SeoRunStatus'], bindings: { RunStatuses, SeoRunStatuses } }),

  decision(webflow, 'matchesWebflowSelection', [
    'outcome === (' + sameHost + ' && (localeId === null || run.localeId === localeId) && (full === undefined || full === run.full))',
  ]),
  decision(webflow, 'webflowRevisionChanged', [
    '!outcome === (previous === null || incoming === null || previous === incoming)',
  ]),
  decision(webflow, 'webflowCheckpoint', [
    '(outcome.status === "running") === (cursor !== null || failure === "interrupted" || failure === "provider_rate_limited")',
    '(outcome.status === "completed") === (cursor === null && failure === undefined && total === seen && previous && page)',
    'outcome.status === "running" || outcome.status === "completed" || outcome.status === "partial"',
    'outcome.catalogComplete === (previous && page && (outcome.status === "running" || total === seen))',
  ], { strings: ['WebflowSnapshotFailure', 'RunStatus'], bindings: { RunStatuses }, output: 'WebflowCheckpoint' }),
]
