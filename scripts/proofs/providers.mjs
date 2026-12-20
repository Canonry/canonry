// Contracts start after the SDK payload is decoded. A missing response,
// an explicit non-search and evidence of retrieval have different effects.
import { CompletionStatuses, SourceRelationships } from '../../packages/contracts/src/answer-evidence.ts'
import { RetrievalStatuses } from '../../packages/contracts/src/retrieval.ts'

function decision(file, name, ensures, options = {}) {
  return { file: file + '.ts', name, ensures, ...options }
}

function provider(name, module, ...spec) {
  return decision('packages/provider-' + name + '/src/' + module, ...spec)
}

const retrieval = { bindings: { RetrievalStatuses } }
const gateway = 'apps/mcp-gateway/src/'

export const providersRules = [
  decision('packages/contracts/src/retry', 'retryableHttpStatus', [
    'status === undefined ==> outcome',
    'status !== undefined ==> (!outcome === (status < 500 && status !== 429))',
  ]),
  decision('packages/contracts/src/retry', 'providerRetryBudget', [
    '!outcome === (askedMs !== null && askedMs > 65000)',
  ]),
  provider('answer-services', 'core/evidence', 'streamCutShort', [
    'outcome === (status === "complete" && ended !== "terminal")',
  ], { strings: ['CompletionStatus'], bindings: { CompletionStatuses } }),
  provider('answer-services', 'core/evidence', 'priceableBasis', [
    '!outcome === (tokens !== "reported" || searches === "unknown")',
  ], { strings: ['CountBasis', 'TokenUsageBasis'] }),
  provider('answer-services', 'services/parallel/parse', 'parallelCompletion', [
    '(outcome === "pending") === (id !== null && (status === "queued" || status === "in_progress"))',
    '(outcome === "complete") === (answer === "completed" && (status === null || status === "completed"))',
    '(outcome === "partial") === (status === "incomplete" || (status === null && answer === "incomplete") || (status === "completed" && answer !== null && answer !== "completed"))',
    'outcome in ["complete", "pending", "partial", "failed"]',
  ], { bindings: { CompletionStatuses } }),
  provider('answer-services', 'services/parallel/parse', 'trailCountKnown', [
    '!outcome === (!complete && count <= 0)',
  ]),
  decision('packages/contracts/src/sweep-pricing', 'uncachedInputTokens', [
    'outcome >= 0',
    '(outcome === 0) === (cached + written >= total)',
    'outcome > 0 ==> outcome + cached + written === total',
    'total >= 0 && cached >= 0 && written >= 0 ==> outcome <= total',
  ], { defaults: { written: '0' } }),
  provider('claude', 'batch', 'batchRejection', [
    '(outcome === "retry") === (status === 429)',
    '(outcome === "ambiguous") === (status < 400 || status > 499 || status === 408 || status === 409)',
    '(outcome === "rejected") === (status >= 400 && status <= 499 && !(status in [408,409,429]))',
  ]),
  provider('openai', 'normalize', 'openaiRetrieval', [
    '(outcome === "used") === searched',
    '(outcome === "not-used") === (!searched && (status === undefined || status === "completed"))',
    '(outcome === "unknown") === (!searched && status !== undefined && status !== "completed")',
  ], retrieval),
  provider('gemini', 'adapter', 'geminiWithoutSearchEvidence', [
    '(outcome === "not-used") === (hasAnswer && stopped && promptTokens >= 1 && promptTokens <= 60)',
    'outcome === "not-used" || outcome === "unknown"',
  ], { ...retrieval, constants: ['QUERY_ONLY_PROMPT_TOKEN_LIMIT'] }),
  provider('muse', 'normalize', 'museRetrieval', [
    '(outcome === "used") === (completedSearch && answered)',
    '(outcome === "unknown") === (!answered || (failedSearch && !completedSearch))',
    '(outcome === "not-used") === (answered && !completedSearch && !failedSearch)',
  ]),
  provider('perplexity', 'normalize', 'perplexityRetrieval', [
    'item in ["search_results", "fetch_url_results"] ==> outcome === "used"',
    'item === "message" ==> outcome === "not-used"',
    '!(item in ["search_results", "fetch_url_results", "message"]) ==> outcome === previous',
  ], { strings: ['RetrievalStatus'], constants: ['RETRIEVAL_OUTPUT_TYPES'] }),
  provider('openrouter', 'adapter', 'textAnswerModel', [
    '!outcome === (!("text" in output) || "audio" in output || "image" in output)',
  ]),
  provider('openrouter', 'adapter', 'openRouterRetrieval', [
    '(outcome === "unknown") === (sourceCount <= 0 && searchCount <= 0)',
    'outcome === "unknown" || outcome === "used"',
  ], retrieval),
  provider('answer-services', 'services/cloro/parse', 'sourcesRelationship', [
    '(outcome === "page-read") === (profileId === "bing-aimode")',
    '(outcome === "answer-support") === (profileId !== "bing-aimode")',
  ], { bindings: { SourceRelationships } }),
  decision('packages/contracts/src/telemetry', 'ghostSweep', [
    'outcome === (withoutProviders && eventName in ["run.completed", "run.aborted"] && location in ["lax","nyc","chi"])',
  ], { constants: ['GHOST_TELEMETRY_TEST_LOCATIONS'] }),
  decision(gateway + 'server', 'permitsGatewayScopes', [
    '!outcome === exists(s:string, s in requested && !(s in ["read", "offline_access"]))',
  ]),
  decision(gateway + 'server', 'acceptsGatewayAudience', [
    'workspace === undefined ==> outcome === (audience !== undefined)',
    'workspace === null ==> outcome === (audience === null)',
    'workspace !== null && workspace !== undefined ==> outcome === (audience === workspace)',
  ]),
  decision(gateway + 'proxy', 'gatewayCapacity', [
    '!outcome.grantFull === (grant < 16)',
    '!outcome.userFull === (user < 32)',
    '!outcome.globalFull === (total < 1000)',
  ], { output: 'GatewayCapacity', constants: ['MAX_GRANT_SESSIONS', 'MAX_USER_SESSIONS', 'MAX_SESSIONS'] }),
  decision(gateway + 'proxy', 'catalogReadOnly', [
    '!outcome === (readOnly === undefined || readOnly === false || destructive === undefined || destructive === true)',
  ]),
  decision(gateway + 'proxy', 'canEvictLease', [
    '!outcome === (active || (userFull && !sameUser) || (grantFull && !sameGrant))',
  ]),
]
