// Contracts start after the SDK payload is decoded. A missing response,
// an explicit non-search and evidence of retrieval have different effects.
import { parseSignature } from './translate.mjs'

function decision(file, name, ensures, options = {}) {
  return { file: file + '.ts', ...parseSignature(name), ensures, ...options }
}

function provider(name, module, ...spec) {
  return decision('packages/provider-' + name + '/src/' + module, ...spec)
}

const gateway = 'apps/mcp-gateway/src/'

export const providersRules = [
  decision('packages/contracts/src/retry', 'retryableHttpStatus(status)', [
    'status === undefined ==> outcome',
    'status !== undefined ==> (!outcome === (status < 500 && status !== 429))',
  ]),
  decision('packages/contracts/src/retry', 'providerRetryBudget(askedMs)', [
    '!outcome === (askedMs !== null && askedMs > 65000)',
  ]),
  decision('packages/contracts/src/seo', 'rankingDepthOn(asked, limit)', [
    'outcome <= asked',
    'outcome <= limit',
    'outcome === asked || outcome === limit',
  ]),
  decision('packages/canonry/src/provider-accounts', 'lendsSeoAccount(ownKey, allowed, seoEnabled, connectionEnabled, selfHosted)', [
    '!outcome === (ownKey || !allowed || !seoEnabled || !connectionEnabled || !selfHosted)',
  ]),
  provider('answer-services', 'core/evidence', 'streamCutShort(status, ended)', [
    'outcome === (status === "complete" && ended !== "terminal")',
  ], { strings: ['CompletionStatus'] }),
  provider('answer-services', 'core/evidence', 'priceableBasis(tokens, searches)', [
    '!outcome === (tokens !== "reported" || searches === "unknown")',
  ], { strings: ['CountBasis', 'TokenUsageBasis'] }),
  provider('answer-services', 'services/parallel/parse', 'parallelCompletion(status, answer, id)', [
    '(outcome === "pending") === (id !== null && (status === "queued" || status === "in_progress"))',
    '(outcome === "complete") === (answer === "completed" && (status === null || status === "completed"))',
    '(outcome === "partial") === (status === "incomplete" || (status === null && answer === "incomplete") || (status === "completed" && answer !== null && answer !== "completed"))',
    'outcome in ["complete", "pending", "partial", "failed"]',
  ], ),
  provider('answer-services', 'services/parallel/parse', 'trailCountKnown(complete, count)', [
    '!outcome === (!complete && count <= 0)',
  ]),
  decision('packages/contracts/src/sweep-pricing', 'uncachedInputTokens(total, cached, written)', [
    'outcome >= 0',
    '(outcome === 0) === (cached + written >= total)',
    'outcome > 0 ==> outcome + cached + written === total',
    'total >= 0 && cached >= 0 && written >= 0 ==> outcome <= total',
  ], { defaults: { written: '0' } }),
  provider('claude', 'batch', 'batchRejection(status)', [
    '(outcome === "retry") === (status === 429)',
    '(outcome === "ambiguous") === (status < 400 || status > 499 || status === 408 || status === 409)',
    '(outcome === "rejected") === (status >= 400 && status <= 499 && !(status in [408,409,429]))',
  ]),
  provider('openai', 'normalize', 'openaiRetrieval(searched, status)', [
    '(outcome === "used") === searched',
    '(outcome === "not-used") === (!searched && (status === undefined || status === "completed"))',
    '(outcome === "unknown") === (!searched && status !== undefined && status !== "completed")',
  ]),
  provider('gemini', 'adapter', 'geminiWithoutSearchEvidence(stopped, hasAnswer, promptTokens)', [
    '(outcome === "not-used") === (hasAnswer && stopped && promptTokens >= 1 && promptTokens <= 60)',
    'outcome === "not-used" || outcome === "unknown"',
  ]),
  provider('muse', 'normalize', 'museRetrieval(answered, completedSearch, failedSearch)', [
    '(outcome === "used") === (completedSearch && answered)',
    '(outcome === "unknown") === (!answered || (failedSearch && !completedSearch))',
    '(outcome === "not-used") === (answered && !completedSearch && !failedSearch)',
  ]),
  provider('perplexity', 'normalize', 'perplexityRetrieval(previous, item)', [
    'item in ["search_results", "fetch_url_results"] ==> outcome === "used"',
    'item === "message" ==> outcome === "not-used"',
    '!(item in ["search_results", "fetch_url_results", "message"]) ==> outcome === previous',
  ], { strings: ['RetrievalStatus'] }),
  provider('openrouter', 'adapter', 'textAnswerModel(output)', [
    '!outcome === (!("text" in output) || "audio" in output || "image" in output)',
  ]),
  provider('openrouter', 'adapter', 'openRouterRetrieval(searchCount, sourceCount)', [
    '(outcome === "unknown") === (sourceCount <= 0 && searchCount <= 0)',
    'outcome === "unknown" || outcome === "used"',
  ]),
  provider('answer-services', 'services/cloro/parse', 'sourcesRelationship(profileId)', [
    '(outcome === "page-read") === (profileId === "bing-aimode")',
    '(outcome === "answer-support") === (profileId !== "bing-aimode")',
  ], ),
  decision('packages/contracts/src/telemetry', 'ghostSweep(eventName, withoutProviders, location)', [
    'outcome === (withoutProviders && eventName in ["run.completed", "run.aborted"] && location in ["lax","nyc","chi"])',
  ], ),
  decision(gateway + 'server', 'permitsGatewayScopes(requested, actions)', [
    '!outcome === (("write" in requested) !== actions || (actions && !("read" in requested)) || exists(s:string, s in requested && !(s in ["read", "offline_access", "write"])))',
  ]),
  decision(gateway + 'server', 'matchesActionGrant(dedicated, shared, scope, grant, optedIn)', [
    'outcome === ((!scope && !grant && !dedicated && !optedIn) || (scope && grant && ((dedicated && !shared && !optedIn) || (!dedicated && shared && optedIn))))',
  ]),
  decision(gateway + 'server', 'requestsActions(dedicated, shared, write)', [
    'outcome === (dedicated || (shared && write))',
  ]),
  decision(gateway + 'upstream', 'matchesTokenScopes(scopes, actions)', [
    '!outcome === (!("read" in scopes) || ("write" in scopes) !== actions || exists(s:string, s in scopes && !(s in ["read", "offline_access", "write"])))',
  ]),
  decision(gateway + 'server', 'acceptsGatewayAudience(audience, workspace)', [
    'workspace === undefined ==> outcome === (audience !== undefined)',
    'workspace === null ==> outcome === (audience === null)',
    'workspace !== null && workspace !== undefined ==> outcome === (audience === workspace)',
  ]),
  decision(gateway + 'proxy', 'gatewayCapacity(grant, user, total)', [
    '!outcome.grantFull === (grant < 16)',
    '!outcome.userFull === (user < 32)',
    '!outcome.globalFull === (total < 1000)',
  ], { output: 'GatewayCapacity' }),
  decision(gateway + 'proxy', 'acceptsTool(actions, readOnly, destructive)', [
    '!actions ==> (!outcome === (readOnly === undefined || readOnly === false || destructive === undefined || destructive === true))',
    'actions ==> (outcome === (readOnly !== undefined && destructive !== undefined && readOnly !== destructive))',
  ]),
  decision(gateway + 'proxy', 'toolTimeoutMs(actions, destructive, normal)', [
    'actions && destructive === true ? outcome === 420000 : outcome === normal',
  ], { output: 'number' }),
  decision(gateway + 'proxy', 'canReplay(method, actions)', [
    '!outcome === (actions && method === "tools/call")',
  ]),
  decision(gateway + 'proxy', 'canEvictLease(active, grantFull, sameGrant, userFull, sameUser)', [
    '!outcome === (active || (userFull && !sameUser) || (grantFull && !sameGrant))',
  ]),
]
