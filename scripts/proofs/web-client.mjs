// A dashboard action has a destination independent of the SDK symbol in its
// implementation. Check the actual imported operation and positional origins
// at dispatch. Transport, retries, response mapping and reachability are separate.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import * as ts from 'typescript/ast'
import * as sdk from '../../packages/api-client-generated/src/generated/sdk.gen.ts'
import * as publicSdk from '../../packages/api-client-generated/src/index.ts'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, name } from './syntax.mjs'

const file = 'apps/web/src/api.ts'
const clientPackage = '@canonry/canonry-api-client'

// Name the public actions by resource. In particular, the verbs for replacing,
// appending and removing a basket share the same path and argument types.
const instance = {
  projects: { GET: 'fetchProjects', POST: 'createOnboardingProject' },
  'projects/{name}': { GET: 'fetchProject', PUT: 'createProject', PATCH: 'updateProject', DELETE: 'deleteProject' },
  runs: { GET: 'fetchAllRuns', POST: 'triggerAllRuns' },
  'runs/{id}': { GET: 'fetchRunDetail' },
  apply: { POST: 'applyProjectConfig' },
  settings: { GET: 'fetchSettings' },
  'settings/providers/{name}': { GET: 'fetchProviderConnection', PUT: 'updateProviderConfig', DELETE: 'disconnectProvider' },
  'settings/providers/{name}/test': { POST: 'testProviderConnection' },
  'settings/providers/reload': { POST: 'reloadProviderConnections' },
  'settings/google': { PUT: 'updateGoogleAuthConfig' },
  'settings/bing': { PUT: 'updateBingSettings' },
  'settings/cdp': { PUT: 'configureCdp' },
  'cdp/status': { GET: 'fetchCdpStatus' },
  'keys/self': { GET: 'fetchCurrentApiKey' },
  'auth/chatgpt/status': { GET: 'fetchChatGptStatus' },
  'auth/chatgpt/models': { GET: 'fetchChatGptModels' },
  'auth/chatgpt/model': { PUT: 'chooseChatGptModel' },
  'auth/chatgpt/disconnect': { POST: 'disconnectChatGpt' },
  'telemetry/onboarding': { POST: 'recordOnboardingEvent' },
  'backlinks/status': { GET: 'fetchBacklinksStatus' },
  'backlinks/install': { POST: 'installBacklinks' },
  'backlinks/syncs/latest': { GET: 'fetchLatestReleaseSync' },
  'backlinks/syncs': { GET: 'fetchReleaseSyncs', POST: 'triggerReleaseSync' },
  'backlinks/releases': { GET: 'fetchCachedReleases' },
  'backlinks/latest-release': { GET: 'fetchLatestAvailableRelease' },
  'backlinks/cache/{release}': { DELETE: 'pruneCachedRelease' },
}

const project = {
  runs: { GET: 'fetchProjectRuns', POST: 'triggerRun' },
  queries: { GET: 'fetchQueries', PUT: 'setQueries', POST: 'appendQueries', DELETE: 'removeQueries' },
  'queries/generate': { POST: 'generateQueries' },
  competitors: { GET: 'fetchCompetitors', PUT: 'setCompetitors', POST: 'appendCompetitors' },
  'competitors/{id}': { DELETE: 'removeCompetitorById' },
  locations: { POST: 'addLocation' },
  'locations/{label}': { DELETE: 'removeLocation' },
  'locations/default': { PUT: 'setDefaultLocation' },
  timeline: { GET: 'fetchTimeline' },
  overview: { GET: 'fetchProjectOverview' },
  'overview-summary': { GET: 'fetchProjectOverviewSummary' },
  schedule: { GET: 'fetchSchedule', PUT: 'saveSchedule', DELETE: 'removeSchedule' },
  schedules: { GET: 'fetchSchedules' },
  'schedule/preview': { POST: 'previewSchedule' },
  notifications: { GET: 'listNotifications', POST: 'addNotification' },
  'notifications/{id}': { DELETE: 'removeNotification' },
  'notifications/{id}/test': { POST: 'sendTestNotification' },
  'analytics/metrics': { GET: 'fetchAnalyticsMetrics' },
  'google/connections': { GET: 'fetchGoogleConnections' },
  'google/connect': { POST: 'googleConnect' },
  'google/connections/{type}': { DELETE: 'googleDisconnect' },
  'google/connections/{type}/reuse': { POST: 'reuseGoogleSignIn' },
  'google/properties': { GET: 'fetchGoogleProperties' },
  'google/connections/{type}/property': { PUT: 'saveGoogleProperty' },
  'google/connections/{type}/sitemap': { PUT: 'saveSitemapUrl' },
  'google/gsc/report': { GET: 'fetchGscReport' },
  'google/gsc/sync': { POST: 'triggerGscSync' },
  'google/gsc/performance': { GET: 'fetchGscPerformance' },
  'google/gsc/performance/daily': { GET: 'fetchGscPerformanceDaily' },
  'google/gsc/inspect': { POST: 'inspectGscUrl' },
  'google/gsc/inspections': { GET: 'fetchGscInspections' },
  'google/gsc/deindexed': { GET: 'fetchGscDeindexed' },
  'google/gsc/coverage': { GET: 'fetchGscCoverage' },
  'google/gsc/coverage/history': { GET: 'fetchGscCoverageHistory' },
  'google/gsc/inspect-sitemap': { POST: 'triggerInspectSitemap' },
  'google/gsc/sitemaps': { GET: 'fetchGscSitemaps' },
  'google/gsc/sitemaps/submit': { POST: 'submitGscSitemaps' },
  'google/gsc/discover-sitemaps': { POST: 'triggerDiscoverSitemaps' },
  'google/indexing/request': { POST: 'requestIndexing' },
  'agent-readiness/runs': { POST: 'triggerSiteAudit' },
  'discover/run': { POST: 'triggerDiscoveryRun' },
  'discover/sessions': { GET: 'fetchDiscoverySessions' },
  'discover/sessions/{id}': { GET: 'fetchDiscoverySession' },
  'discover/sessions/{id}/promote': { GET: 'previewDiscoveryPromote', POST: 'promoteDiscovery' },
  'bing/status': { GET: 'fetchBingStatus' },
  'bing/connect': { POST: 'bingConnect' },
  'bing/oauth/connect': { POST: 'bingSignIn' },
  'bing/disconnect': { DELETE: 'bingDisconnect' },
  'bing/sites': { GET: 'fetchBingSites' },
  'bing/set-site': { POST: 'bingSetSite' },
  'bing/coverage': { GET: 'fetchBingCoverage' },
  'bing/inspections': { GET: 'fetchBingInspections' },
  'bing/inspect-url': { POST: 'inspectBingUrl' },
  'bing/sitemaps': { POST: 'bingSubmitSitemap' },
  'bing/sync': { POST: 'triggerBingSync' },
  'bing/inspect-sitemap': { POST: 'inspectBingSitemap' },
  'bing/request-indexing': { POST: 'bingRequestIndexing' },
  'bing/performance': { GET: 'fetchBingPerformance' },
  'ga/status': { GET: 'fetchGaStatus' },
  'ga/properties': { GET: 'fetchGaProperties' },
  'ga/traffic': { GET: 'fetchGaTraffic' },
  'ga/sync': { POST: 'triggerGaSync' },
  'ga/connect': { POST: 'connectGa' },
  'ga/disconnect': { DELETE: 'disconnectGa' },
  'ga/ai-referral-history': { GET: 'fetchGaAiReferralHistory' },
  'ga/social-referral-history': { GET: 'fetchGaSocialReferralHistory' },
  'ga/session-history': { GET: 'fetchGaSessionHistory' },
  'traffic/sources': { GET: 'fetchServerTrafficSources' },
  'traffic/import': { POST: 'importServerTrafficLog' },
  'traffic/sources/{id}/activate': { POST: 'activateServerTrafficSource' },
  'traffic/status': { GET: 'fetchServerTrafficStatus' },
  'traffic/sources/{id}': { GET: 'fetchServerTrafficSource' },
  'traffic/events': { GET: 'fetchServerTrafficEvents' },
  'traffic/connect/cloud-run': { POST: 'connectServerTrafficCloudRun' },
  'traffic/connect/wordpress': { POST: 'connectServerTrafficWordpress' },
  'traffic/connect/vercel': { POST: 'connectServerTrafficVercel' },
  'traffic/sources/{id}/sync': { POST: 'triggerServerTrafficSync' },
  'traffic/sources/{id}/backfill': { POST: 'triggerServerTrafficBackfill' },
  insights: { GET: 'fetchInsights' },
  'citations/visibility': { GET: 'fetchCitationVisibility' },
  'backlinks/summary': { GET: 'fetchBacklinkSummary' },
  'backlinks/domains': { GET: 'fetchBacklinkDomains' },
  'backlinks/extract': { POST: 'triggerBacklinkExtract' },
  trends: { GET: 'fetchTrends' },
  'agent/conversations': { GET: 'listAgentConversations', POST: 'createAgentConversation' },
  'agent/conversations/{id}': { GET: 'getAgentConversation', DELETE: 'deleteAgentConversation' },
  'agent/conversations/{id}/resume': { POST: 'resumeAgentConversation' },
  sentiment: { GET: 'fetchSentiment' },
  'sentiment/settings': { GET: 'fetchSentimentSettings', PUT: 'updateSentimentSettings' },
  'sentiment/evidence': { GET: 'fetchSentimentEvidence' },
  'sentiment/backfill-preview': { GET: 'previewSentimentBackfill' },
  'sentiment/backfills': { POST: 'submitSentimentBackfill' },
  'sentiment/jobs': { GET: 'fetchSentimentJobs' },
  'sentiment/jobs/{jobId}': { GET: 'fetchSentimentJob' },
  'sentiment/compare': { GET: 'fetchSentimentComparison' },
}

function destinations() {
  const byAction = new Map()
  for (const [prefix, routes] of [['/api/v1/', instance], ['/api/v1/projects/{name}/', project]]) {
    for (const [path, verbs] of Object.entries(routes)) {
      for (const [verb, action] of Object.entries(verbs)) {
        assert.ok(!byAction.has(action), action)
        byAction.set(action, verb + ' ' + prefix + path)
      }
    }
  }
  return byAction
}

function imports(tree, operations, symbols) {
  const fromWeb = createRequire(resolve(file))
  assert.equal(fromWeb.resolve(clientPackage), resolve('packages/api-client-generated/src/index.ts'))
  const bindings = new Map()
  let factory
  for (const stmt of tree.statements.filter(ts.isImportDeclaration)) {
    if (stmt.moduleSpecifier.text !== clientPackage || stmt.importClause.isTypeOnly) continue
    for (const item of stmt.importClause.namedBindings.elements) {
      if (item.isTypeOnly) continue
      const id = name(item.propertyName ?? item.name)
      const local = name(item.name)
      assert.equal(symbols.get(local), 1, local)
      if (id === 'createClient') {
        assert.ok(!factory)
        factory = local
      } else {
        assert.ok(operations.has(id) && typeof sdk[id] === 'function' && publicSdk[id] === sdk[id], id)
        bindings.set(local, operations.get(id))
      }
    }
  }
  const init = tree.statements.find(s => ts.isVariableStatement(s) && s.declarationList.declarations[0].name.text === 'heyClient')
  assert.ok(init?.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
  call(declaration(init)[1], factory, 1)
  return bindings
}

// Keep the actual identifier nodes. A use that is not consumed by the model
// (e.g. reassignment or passing the SDK function as a value) fails closed.
function references(root, names) {
  const refs = new Set()
  function visit(node) {
    if (ts.isIdentifier(node) && names.has(node.text)) {
      const p = node.parent
      const key = p.name === node && (ts.isPropertyAssignment(p) || ts.isPropertyAccessExpression(p) || ts.isPropertySignatureDeclaration(p))
      if (!key) refs.add(node)
    }
    node.forEachChild(visit)
  }
  visit(root)
  return refs
}

function unwrap(node) {
  while (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression
  return node
}

// Spreading a selection is safe only before the fixed cursor or comparison
// fields. In particular no spread is allowed on the options or path object.
function fields(node, selection = false) {
  node = unwrap(node)
  assert.ok(ts.isObjectLiteralExpression(node))
  const result = new Map()
  for (const p of node.properties) {
    if (ts.isSpreadAssignment(p)) {
      assert.ok(selection && result.size === 0)
      result.set('*', p.expression)
    } else {
      assert.ok(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))
      const key = name(p.name)
      assert.ok(!result.has(key) && !p.objectAssignmentInitializer, key)
      result.set(key, p.initializer ?? p.name)
    }
  }
  return result
}

// In addition to every URL slot, check positional identities carried in
// specific query and body fields. '*' denotes the whole selection argument.
const projected = {
  fetchTimeline: ['query', 'location', 'limit'],
  appendQueries: ['body', 'queries'],
  removeQueries: ['body', 'queries'],
  generateQueries: ['body', 'provider', 'count'],
  setDefaultLocation: ['body', 'label'],
  chooseChatGptModel: ['body', 'modelId'],
  disconnectProvider: ['body', 'expectedImpactRevision'],
  removeSchedule: ['query', 'expectedUpdatedAt', 'kind'],
  saveGoogleProperty: ['body', 'propertyId'],
  saveSitemapUrl: ['body', 'sitemapUrl'],
  inspectGscUrl: ['body', 'url'],
  submitGscSitemaps: ['body', 'sitemapUrls'],
  configureCdp: ['body', 'host', 'port'],
  bingSetSite: ['body', 'siteUrl'],
  inspectBingUrl: ['body', 'url'],
  bingSubmitSitemap: ['body', 'sitemapUrl'],
  disconnectGa: ['query', 'expectedRevision'],
  fetchInsights: ['query', 'runId'],
  createAgentConversation: ['body', 'id'],
  fetchSentiment: ['query', '*'],
  fetchSentimentEvidence: ['query', '*', 'cursor'],
  submitSentimentBackfill: ['body', 'previewToken', 'idempotencyKey'],
  fetchSentimentJob: ['query', 'attemptCursor'],
  fetchSentimentComparison: ['query', '*', 'fromRunId', 'toRunId'],
}

// These actions forward a whole record. Optional bodies may default to an
// empty record, while a supplied value must pass through unchanged.
const bodies = new Set([
  'createProject', 'createOnboardingProject', 'updateProject', 'addLocation',
  'updateProviderConfig', 'recordOnboardingEvent', 'updateGoogleAuthConfig',
  'previewSchedule', 'saveSchedule', 'addNotification', 'applyProjectConfig',
  'triggerAllRuns', 'triggerGscSync', 'triggerInspectSitemap', 'triggerSiteAudit',
  'triggerDiscoveryRun', 'promoteDiscovery', 'requestIndexing', 'bingRequestIndexing',
  'connectGa', 'importServerTrafficLog', 'connectServerTrafficCloudRun',
  'connectServerTrafficWordpress', 'connectServerTrafficVercel', 'triggerServerTrafficSync',
  'triggerServerTrafficBackfill', 'updateSentimentSettings',
])
const queries = new Set(['fetchGscReport', 'listAgentConversations', 'previewSentimentBackfill'])

function origins(fn, operation, options, delegates) {
  const action = name(fn.name)
  const allowed = new Set()
  const names = new Set(['eval'])
  let position = 0
  function forward(value, key, required) {
    const arg = fn.parameters[position++]
    assert.ok(arg && !arg.dotDotDotToken && !arg.initializer && (!required || !arg.questionToken), key)
    const local = name(arg.name)
    assert.ok(value && !names.has(local), key)
    assert.equal(name(value), local, key + ' must come from argument ' + position)
    names.add(local)
    allowed.add(arg.name).add(value)
  }
  const keys = [...operation.matchAll(/\{(\w+)\}/g)].map(m => m[1])
  assert.equal(options.has('path'), keys.length > 0)
  if (keys.length) {
    const path = fields(options.get('path'))
    assert.equal(path.size, keys.length)
    for (const key of keys) forward(path.get(key), key, true)
  }
  if (action === 'setQueries') {
    const choice = unwrap(options.get('body'))
    assert.ok(ts.isConditionalExpression(choice) && ts.isBinaryExpression(choice.condition)
      && choice.condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
      && name(choice.condition.right) === 'undefined')
    const plain = fields(choice.whenTrue)
    const guarded = fields(choice.whenFalse)
    assert.deepEqual(new Set(plain.keys()), new Set(['queries']))
    assert.deepEqual(new Set(guarded.keys()), new Set(['replacement', 'expectedQueries']))
    forward(plain.get('queries'), 'queries', true)
    forward(guarded.get('expectedQueries'), 'expectedQueries', false)
    assert.equal(name(choice.condition.left), name(fn.parameters[2].name))
    assert.equal(name(guarded.get('replacement')), name(fn.parameters[1].name))
    allowed.add(choice.condition.left).add(guarded.get('replacement'))
    assert.equal(position, fn.parameters.length)
  } else if (Object.hasOwn(projected, action)) {
    const [part, ...slots] = projected[action]
    const record = fields(options.get(part), slots.includes('*'))
    // Even an extra literal after ...selection can replace a caller's scope.
    // Only the summary and evidence readers add their own paging fields.
    const fixed = action === 'fetchSentiment' ? ['include', 'queryLimit', 'queryCursor']
      : action === 'fetchSentimentEvidence' ? ['limit'] : []
    assert.deepEqual(new Set(record.keys()), new Set([...slots, ...fixed]), action)
    for (const key of slots) forward(record.get(key), key, false)
    assert.equal(position, fn.parameters.length)
  } else if (bodies.has(action) || queries.has(action)) {
    const part = bodies.has(action) ? 'body' : 'query'
    let value = unwrap(options.get(part))
    if (ts.isBinaryExpression(value)) {
      assert.equal(value.operatorToken.kind, ts.SyntaxKind.QuestionQuestionToken)
      assert.equal(fields(value.right).size, 0)
      value = value.left
    }
    forward(value, part, false)
    if (action === 'importServerTrafficLog') forward(options.get('signal'), 'signal', true)
    if (action === 'updateProject') {
      allowed.add(fn.body.statements[0].expression.right)
      // The PUT payload is assembled only after the PATCH path has returned.
      const putBody = fn.body.statements.at(-1).expression.arguments[1]
      for (const ref of references(putBody, new Set([name(value)]))) allowed.add(ref)
    }
    assert.equal(position, fn.parameters.length)
  }
  for (const input of delegates) {
    if (!position) forward(input, 'project', true)
    assert.equal(name(input), name(fn.parameters[0].name))
    allowed.add(input)
  }
  for (const ref of references(fn, names)) assert.ok(allowed.delete(ref), 'Unexpected reference to ' + ref.text)
  assert.equal(allowed.size, 0)
}

function invoker(fn) {
  assert.equal(fn.parameters.length, 1)
  const [param] = fn.parameters
  assert.ok(!param.initializer && !param.dotDotDotToken)
  const [, start] = declaration(fn.body.statements[0])
  assert.ok(ts.isAwaitExpression(start))
  const callback = name(param.name)
  call(start.expression, callback, 0)
  const refs = references(fn, new Set([callback, 'eval']))
  assert.ok(refs.delete(param.name) && refs.delete(start.expression.expression) && !refs.size)
}

// Project settings use revision-checked PATCH when the revision is supplied,
// otherwise read the same project and use PUT. Other composite reads and
// edits also have to keep the original project across both calls.
const edit = ['fetchProject', 'createProject']
const composites = new Map([
  ['updateOwnedDomains', edit], ['updateAliases', edit], ['updateProject', edit],
  ['fetchConnectedBingCoverage', ['fetchBingStatus', 'fetchBingCoverage']],
])

function consume(refs, target, arity) {
  const ref = [...refs].find(n => n.text === target)
  assert.ok(ref && refs.delete(ref) && ref.parent.expression === ref, 'Missing direct call to ' + target)
  call(ref.parent, target, arity)
  return ref.parent
}

function composite(fn, refs) {
  const action = name(fn.name)
  const targets = composites.get(action)
  if (!targets) return []
  const [read, write] = targets
  const load = consume(refs, read, 1)
  const save = consume(refs, write, targets === edit ? 2 : 1)
  const stmts = fn.body.statements
  const offset = action === 'updateProject' ? 1 : 0
  const [, start] = declaration(stmts[offset])
  assert.ok(ts.isAwaitExpression(start) && ts.isReturnStatement(stmts.at(-1)) && stmts.at(-1).expression === save)
  if (targets === edit) {
    assert.ok(stmts.length === offset + 2 && start.expression === load)
  } else {
    // The optional Bing status probe tolerates failure before the coverage read.
    const fallback = start.expression
    assert.ok(ts.isCallExpression(fallback) && ts.isPropertyAccessExpression(fallback.expression))
    assert.ok(name(fallback.expression.name) === 'catch' && fallback.expression.expression === load)
  }
  return [load.arguments[0], save.arguments[0]]
}

function primary(fn, invoke, options, bind) {
  const action = name(fn.name)
  if (action === 'fetchSentiment') {
    // The same local reader closes over the project for every page.
    const [read, reader] = declaration(fn.body.statements[0])
    assert.ok(ts.isArrowFunction(reader) && reader.body === invoke && reader.parameters.length === 1)
    const [cursor] = reader.parameters
    assert.ok(!cursor.initializer && !cursor.dotDotDotToken)
    const query = fields(options.get('query'), true)
    assert.equal(name(query.get('queryCursor')), name(cursor.name))
    assert.equal(references(reader, new Set([name(cursor.name)])).size, 2)
    const [, first] = declaration(fn.body.statements[1])
    assert.ok(ts.isAwaitExpression(first))
    call(first.expression, read, 0)
    bind(reader)
    return
  }
  if (action === 'updateProject') {
    const [branch] = fn.body.statements
    assert.ok(ts.isIfStatement(branch) && !branch.elseStatement)
    const guard = branch.expression
    assert.ok(ts.isBinaryExpression(guard) && guard.operatorToken.kind === ts.SyntaxKind.InKeyword)
    assert.ok(ts.isStringLiteral(guard.left) && guard.left.text === 'expectedConfigRevision')
    assert.equal(name(guard.right), name(fn.parameters[1].name))
    assert.ok(ts.isReturnStatement(invoke.parent) && branch.thenStatement.statements[0] === invoke.parent)
    return
  }
  // The other public wrappers dispatch directly after local request setup,
  // sometimes inside a try block or the onboarding retry loop.
  const result = ts.isAwaitExpression(invoke.parent) ? invoke.parent : invoke
  let stmt = result.parent
  if (ts.isVariableDeclaration(stmt)) {
    stmt = stmt.parent.parent
    assert.ok(declaration(stmt)[1] === result)
  } else assert.ok(ts.isReturnStatement(stmt) || ts.isExpressionStatement(stmt))
  if (ts.isTryStatement(stmt.parent.parent)) {
    assert.ok(stmt.parent.parent.tryBlock === stmt.parent && stmt.parent.statements[0] === stmt)
    stmt = stmt.parent.parent
  }
  if (action === 'recordOnboardingEvent') {
    const [retry] = fn.body.statements
    assert.ok(ts.isForStatement(retry) && retry.statement.statements[0] === stmt)
    return
  }
  assert.ok(stmt.parent === fn.body)
  for (const prior of fn.body.statements) {
    if (prior === stmt) break
    if (ts.isVariableStatement(prior)) continue
    assert.ok(ts.isIfStatement(prior) && !prior.elseStatement && ts.isExpressionStatement(prior.thenStatement))
  }
}

function dispatch(fn, refs, bindings, operation, bind) {
  const invoke = consume(refs, 'invokeWeb', 1)
  const [closure] = invoke.arguments
  assert.ok(ts.isArrowFunction(closure) && !closure.parameters.length && !closure.modifiers?.length)
  const target = name(closure.body.expression)
  assert.equal(bindings.get(target), operation, target + ' should dispatch ' + operation)
  const [request] = call(closure.body, target, 1)
  assert.ok(refs.delete(closure.body.expression))
  const options = fields(request)
  for (const key of options.keys()) assert.ok(['path', 'client', 'body', 'query', 'signal'].includes(key), key)
  assert.equal(name(options.get('client')), 'heyClient')
  primary(fn, invoke, options, bind)
  bind(closure)
  return options
}

export function webBindings(operations) {
  const sites = []
  const expected = destinations()
  const inputs = [...Object.keys(projected), ...bodies, ...queries]
  assert.equal(new Set(inputs).size, inputs.length)
  for (const action of inputs) assert.ok(expected.has(action), action)
  const pending = new Set(['invokeWeb', ...expected.keys(), ...composites.keys()])
  for (const { tree } of proofSources([{ file }])) {
    const bind = fn => sites.push({ file, start: fn.getStart(tree) })
    const symbols = declarations(tree)
    const bindings = imports(tree, operations, symbols)
    const watched = new Set([...pending, ...bindings.keys()])
    for (const key of [...watched, 'heyClient']) assert.equal(symbols.get(key), 1, key)
    for (const fn of tree.statements) {
      if (ts.isImportDeclaration(fn)) continue
      const refs = references(fn, watched)
      if (!refs.size) continue
      const action = ts.isFunctionDeclaration(fn) && name(fn.name)
      const line = tree.getLineAndCharacterOfPosition(fn.getStart(tree)).line + 1
      try {
        assert.ok(pending.delete(action) && refs.delete(fn.name), 'Unclassified dispatch')
        assert.ok(fn.body && !fn.asteriskToken && fn.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
        if (action === 'invokeWeb') invoker(fn)
        else {
          const operation = expected.get(action)
          const options = operation ? dispatch(fn, refs, bindings, operation, bind) : new Map()
          origins(fn, operation ?? '', options, composite(fn, refs))
        }
        assert.deepEqual([...refs].map(name), [], 'Unchecked references')
        bind(fn)
      } catch (error) {
        throw new Error(file + ':' + line + ' ' + action, { cause: error })
      }
    }
  }
  assert.deepEqual([...pending], [], 'Missing web dispatch')
  return sites
}
