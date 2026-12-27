// The invalidation oracle uses HTTP path segments, independent of the
// generated operation ids and their overlapping camel-case prefixes.
// Exercise the actual dashboard predicates at the TanStack boundary.
// The finite check covers the GET catalog and the project/profile states
// below. Subscription, cache hashing and refetch timing remain runtime tests.
import assert from 'node:assert/strict'
import { posix } from 'node:path'
import * as ts from 'typescript/ast'
import * as keys from '../../packages/api-client-generated/src/react-query.ts'
import {
  PROJECT_QUERY_DOMAINS, invalidateProjectQueryDomain, invalidateQueryTrackingPublication, refreshQueriesAfterWrite,
} from '../../apps/web/src/queries/query-invalidation.ts'
import { document } from './document.mjs'
import { proofSources } from './sources.mjs'
import { declaration, declarations, imported, method, name } from './syntax.mjs'

const web = 'apps/web/src/'
const invalidation = web + 'queries/query-invalidation.ts'
const domains = {
  project: '', setup: 'setup', google: 'google', gsc: 'google/gsc', bing: 'bing', ga: 'ga',
  webAnalytics: 'web-analytics', gbp: 'gbp', ads: 'ads', googleAds: 'google-ads', gtm: 'gtm',
  conversionTracking: 'conversion-tracking', traffic: 'traffic', discovery: 'discover',
  researchRuns: 'research/runs', visibilityReport: 'visibility-report',
  queryTracking: 'query-tracking', technicalAeo: 'agent-readiness', seo: 'seo',
  trends: 'trends', sitemaps: 'sitemaps', runs: 'runs', runAdmission: 'run-admission',
  runPreview: 'run-preview',
}

function predicate(action, ...args) {
  // Capture exactly one invocation and require the caller to receive its result.
  const result = Promise.resolve()
  let match
  const returned = action({ invalidateQueries(filters) {
    assert.equal(match, undefined)
    assert.deepEqual(Object.keys(filters), ['predicate'])
    match = filters.predicate
    return result
  } }, ...args)
  assert.equal(returned, result)
  assert.equal(typeof match, 'function')
  return match
}

function verifyInvalidations() {
  const projectName = 'alpha / east'
  const profileId = 'profile'
  const reads = []
  const project = '/api/v1/projects/{name}'
  for (const [url, { get }] of Object.entries(document.paths)) {
    if (!get || get.responses[200]?.content?.['text/event-stream']) continue
    const resource = url === project ? '' : url.startsWith(project + '/') ? url.slice(project.length + 1) : undefined
    const key = keys[get.operationId + 'QueryKey']
    assert.equal(typeof key, 'function', url)
    for (const owner of [projectName, 'other', undefined]) {
      for (const profile of [profileId, 'other', undefined]) {
        const queryKey = key({
          baseUrl: '/canonry', path: owner === undefined ? undefined : { name: owner },
          query: profile === undefined ? undefined : { profileId: profile },
        })
        reads.push({ url, resource, owner, profile, queryKey })
      }
    }
  }
  verifyWriteFilters(reads, projectName)
  const check = (label, match, expected) => {
    let hits = 0
    for (const read of reads) {
      const yes = expected(read)
      if (yes) hits++
      if (match({ queryKey: read.queryKey }) !== yes) {
        assert.fail(label + ' should ' + (yes ? 'include ' : 'exclude ') + read.url + ' ' + JSON.stringify(read.queryKey))
      }
    }
    assert.ok(hits > 0, label)
    for (const queryKey of [[], ['projects', projectName], ['sentiment', projectName]]) {
      assert.equal(match({ queryKey }), false, label)
    }
  }
  assert.deepEqual(new Set(Object.keys(PROJECT_QUERY_DOMAINS)), new Set(Object.keys(domains)))
  for (const [domain, root] of Object.entries(domains)) {
    for (const scope of [undefined, { projectName }, { projectName, profileId }]) {
      // The status belongs to no project, and says which of them have a Google source.
      check(domain, predicate(invalidateProjectQueryDomain, domain, scope), ({ url, resource, owner, profile }) =>
        (domain === 'google' && url === '/api/v1/status')
        || ((resource === root || (root !== '' && resource?.startsWith(root + '/') === true))
          && (!scope || (owner === projectName && (!scope.profileId || profile === profileId)))))
    }
  }
  check('publication', predicate(invalidateQueryTrackingPublication, projectName), ({ resource, owner }) =>
    owner === projectName && (['', 'queries', 'query-tracking', 'visibility-report'].includes(resource)
      || resource?.startsWith('measurement-') === true))
}

// Given an empty identity cache and canonical project names, compare the
// project, launch and Aero filters against every non-stream GET. No cached
// response or alias is assumed. Only mounted reads may be cancelled.
function verifyWriteFilters(reads, projectName) {
  const global = new Set(['projects', 'runs', 'history', 'notifications/events', 'status'].map(path => '/api/v1/' + path))
  const launch = new Set(['', 'overview', 'runs', 'run-preview', 'agent-readiness/runs', 'timeline',
    'seo/overview', 'seo/runs', 'seo/status'])
  for (const event of ['queries', 'runs', 'agent/conversations']) {
    assert.ok(document.paths['/api/v1/projects/{name}/' + event].post)
    const effects = []
    const url = 'https://dashboard.invalid/canonry/api/v1/projects/' + encodeURIComponent(projectName) + '/' + event
    refreshQueriesAfterWrite({
      getQueryCache: () => ({ getAll: () => [] }),
      cancelQueries: filters => effects.push(['cancel', filters]),
      invalidateQueries: filters => effects.push(['invalidate', filters]),
    }, new Request(url, { method: 'POST' }), {})
    const match = effects[0]?.[1].predicate
    assert.equal(typeof match, 'function')
    assert.deepEqual(effects, [
      ['cancel', { predicate: match, type: 'active' }],
      ['invalidate', { predicate: match }],
    ])
    let hits = 0
    for (const { url: path, resource, owner, queryKey } of reads) {
      const owned = resource !== undefined && owner === projectName
      const expected = event === 'agent/conversations'
        ? owned && resource.startsWith('agent/')
        : global.has(path) || (owned && (event === 'queries' || launch.has(resource)))
      if (expected) hits++
      assert.equal(match({ queryKey, state: {} }), expected, event + ' → ' + path)
    }
    assert.ok(hits > 0)
  }
}

// Bind only the checked project branch of the post-write predicate and its
// local filters. The identity scan and project deletion remain uncounted.
function invoked(tree, fn, ids) {
  const calls = new Set(ids)
  for (const id of calls) assert.equal(declarations(tree).get(id), 1, id)
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) calls.delete(node.expression.text)
    node.forEachChild(visit)
  }
  visit(fn.body)
  assert.deepEqual([...calls], [])
}

function invalidationSites() {
  const sites = []
  const pending = new Set([invalidateProjectQueryDomain.name, invalidateQueryTrackingPublication.name])
  for (const { tree } of proofSources([{ file: invalidation }])) {
    const bind = node => sites.push({ file: invalidation, start: node.getStart(tree) })
    const find = id => tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === id)
    const write = find(refreshQueriesAfterWrite.name)
    const locals = new Map()
    for (const stmt of write.body.statements) {
      if (!ts.isVariableStatement(stmt)) continue
      for (const local of stmt.declarationList.declarations) locals.set(local.name.text, local.initializer)
    }
    const end = write.body.statements.at(-1)
    assert.ok(ts.isExpressionStatement(end) && ts.isVoidExpression(end.expression))
    const [options] = method(end.expression.expression, name(write.parameters[0].name), 'invalidateQueries', 1)
    assert.ok(ts.isObjectLiteralExpression(options) && options.properties.length === 1)
    const [field] = options.properties
    assert.ok(ts.isShorthandPropertyAssignment(field) && name(field.name) === 'predicate')
    const choice = locals.get('predicate')
    assert.ok(ts.isConditionalExpression(choice) && name(choice.condition) === 'projectName' && ts.isArrowFunction(choice.whenTrue))
    const filters = ['isProjectRead', 'isGlobalRead', 'isRunStateRead']
    invoked(tree, choice.whenTrue, filters)
    bind(choice.whenTrue)
    for (const id of filters) {
      assert.ok(ts.isArrowFunction(locals.get(id)))
      bind(locals.get(id))
    }
    invoked(tree, locals.get('isProjectRead'), ['isAeroQueryId'])
    bind(find('isAeroQueryId'))
    for (const fn of tree.statements) {
      if (!ts.isFunctionDeclaration(fn) || !pending.delete(fn.name?.text)) continue
      const result = fn.body.statements.at(-1)
      assert.ok(ts.isReturnStatement(result) && ts.isCallExpression(result.expression))
      const invoke = result.expression
      assert.ok(ts.isPropertyAccessExpression(invoke.expression) && name(invoke.expression.name) === 'invalidateQueries')
      const [options] = invoke.arguments
      assert.ok(ts.isObjectLiteralExpression(options) && options.properties.length === 1)
      const [field] = options.properties
      assert.ok(ts.isPropertyAssignment(field) && name(field.name) === 'predicate' && ts.isArrowFunction(field.initializer))
      bind(fn)
      bind(field.initializer)
    }
  }
  assert.equal(pending.size, 0)
  return sites
}

// Prove the hand-built request keys independently of the generated helpers.
// A number denotes the corresponding opaque argument to the API wrapper.
// Every argument must survive in a separate slot, modulo absent optional
// arguments normalized to null. The fixed job prefix is injective on ids.
// Assume immutable render bindings and string ids. No claim about JSON hashing.
const optional = input => ({ optional: input })
const keysByRead = {
  fetchQueries: ['setup', 'resume-queries', 0],
  fetchProviderConnection: ['settings', 'provider-connection', 0],
  fetchAeroPreview: ['aero-preview', 0],
  fetchAnalyticsMetrics: ['analytics-metrics', 0, 1, { extra: 'metricsFrameKey' }, { extra: 'analyticsRevision' }, 2],
  previewSchedule: ['schedule-preview', 0, { extra: 'kind' }, 1],
  fetchSentimentSettings: ['sentiment', 0, 'settings', null, null],
  fetchSentimentJobs: ['sentiment', 0, 'jobs', null, null],
  fetchSentiment: ['sentiment', 0, 'summary', optional(1), null],
  fetchSentimentEvidence: ['sentiment', 0, 'evidence', optional(1), optional(2)],
  fetchSentimentJob: ['sentiment', 0, { prefix: 'job:', input: 1 }, null, optional(2)],
}
const helpers = {
  sentimentQueryKey: 'queries/sentiment.ts',
  setupSavedQueriesKey: 'components/setup/use-setup-queries.ts',
}
const callers = {
  'queries/sentiment.ts': ['fetchSentimentSettings', 'fetchSentimentJobs', 'fetchSentiment'],
  'components/project/SentimentSection.tsx': ['fetchSentimentJob', 'fetchSentimentEvidence'],
  'components/project/VisibilityTrendSection.tsx': ['fetchAnalyticsMetrics'],
  'components/project/ScheduleSection.tsx': ['previewSchedule'],
  'components/settings/ProviderConfigForm.tsx': ['fetchProviderConnection', 'fetchProviderConnection'],
  'components/setup/AiVisibilitySetupPanel.tsx': ['fetchQueries'],
  'components/shared/AeroBar.tsx': ['fetchAeroPreview'],
  'pages/SetupPage.tsx': ['fetchQueries'],
}

function tuple(node, value) {
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) return tuple(node.expression, value)
  assert.ok(ts.isArrayLiteralExpression(node))
  return node.elements.map(value)
}

// Lower the two reusable key builders to positional projections. Each
// occurrence in a callback is then instantiated with its own bindings.
function project(fn) {
  assert.ok(!fn.asteriskToken && fn.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
  assert.ok(!fn.modifiers.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
  const params = fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken)
    return name(p.name)
  })
  assert.equal(new Set(params).size, params.length)
  const [stmt] = fn.body.statements
  assert.ok(fn.body.statements.length === 1 && ts.isReturnStatement(stmt))
  const fields = tuple(stmt.expression, node => {
    if (ts.isStringLiteral(node)) {
      const label = node.text
      return () => label
    }
    const fallback = ts.isBinaryExpression(node)
    if (fallback) assert.ok(node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken && node.right.kind === ts.SyntaxKind.NullKeyword)
    const index = params.indexOf(name(fallback ? node.left : node))
    assert.ok(index >= 0)
    return values => fallback ? (values[index] === undefined ? null : optional(values[index])) : values[index]
  })
  return values => fields.map(field => field(values))
}

function checkQuery(tree, file, callback, key, projections) {
  assert.ok(!callback.parameters.length && !callback.modifiers?.length)
  let read = callback.body
  if (ts.isConditionalExpression(read)) {
    // Setup has no request until a project is selected.
    const fallback = read.whenFalse
    assert.ok(ts.isCallExpression(fallback) && fallback.arguments.length === 1)
    assert.ok(ts.isPropertyAccessExpression(fallback.expression) && name(fallback.expression.expression) === 'Promise'
      && name(fallback.expression.name) === 'resolve' && !declarations(tree).has('Promise'))
    assert.ok(ts.isArrayLiteralExpression(fallback.arguments[0]) && !fallback.arguments[0].elements.length)
    read = read.whenTrue
    assert.equal(name(callback.body.condition), name(read.arguments[0]))
    assert.equal(name(read.expression), 'fetchQueries')
  }
  assert.ok(ts.isCallExpression(read) && !read.questionDotToken)
  const action = name(read.expression)
  const dependency = (symbol, target) => {
    const relative = posix.relative(posix.dirname(file), web + target).replace(/\.ts$/, '.js')
    imported(tree, relative.startsWith('.') ? relative : './' + relative, symbol)
  }
  dependency(action, action === 'fetchAeroPreview' ? 'api-aero.ts' : 'api.ts')
  const argRef = n => {
    if (ts.isNonNullExpression(n)) return name(n.expression)
    if (ts.isPropertyAccessExpression(n) && ts.isNonNullExpression(n.expression)) {
      return name(n.expression.expression) + '.' + name(n.name)
    }
    return name(n)
  }
  const args = read.arguments.map(argRef)
  assert.equal(new Set(args).size, args.length)
  const slot = n => {
    if (ts.isStringLiteral(n)) return n.text
    if (ts.isTemplateExpression(n)) {
      const [part] = n.templateSpans
      assert.ok(n.templateSpans.length === 1 && !part.literal.text)
      return { prefix: n.head.text, input: slot(part.expression) }
    }
    if (ts.isPropertyAccessExpression(n) && n.questionDotToken) {
      const index = args.indexOf(name(n.expression) + '.' + name(n.name))
      return index === -1 ? { extra: name(n.expression) + '?.' + name(n.name) } : index
    }
    const id = name(n)
    if (id === 'undefined') {
      assert.ok(!declarations(tree).has(id))
      return undefined
    }
    const index = args.indexOf(id)
    return index === -1 ? { extra: id } : index
  }
  let actual
  if (ts.isCallExpression(key)) {
    const id = name(key.expression)
    assert.ok(!key.questionDotToken && projections.has(id))
    if (file !== web + helpers[id]) dependency(id, helpers[id])
    actual = projections.get(id)(key.arguments.map(slot))
  } else actual = tuple(key, slot)
  assert.deepEqual(actual, keysByRead[action], action)
  const origins = actual.map(field => field?.optional ?? field?.input ?? field).filter(Number.isInteger)
  assert.deepEqual(origins, args.map((_, index) => index), action + ' missing argument')
  return action
}

function requestSites() {
  const sites = []
  const projections = new Map()
  const files = [...new Set([...Object.values(helpers), ...Object.keys(callers)])]
  for (const { rule: { file }, tree } of proofSources(files.map(path => ({ file: web + path })))) {
    const bind = fn => sites.push({ file, start: fn.getStart(tree) })
    const path = file.slice(web.length)
    for (const [id, source] of Object.entries(helpers)) {
      if (source !== path) continue
      const fn = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === id)
      assert.equal(declarations(tree).get(id), 1)
      projections.set(id, project(fn))
      bind(fn)
    }
    const pending = [...(callers[path] ?? [])]
    function visit(node) {
      if (ts.isPropertyAssignment(node) && node.name.text === 'queryFn' && ts.isArrowFunction(node.initializer)) {
        const fields = new Map()
        for (const property of node.parent.properties) {
          assert.ok(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
          const id = name(property.name)
          assert.ok(!fields.has(id))
          fields.set(id, property.initializer ?? property.name)
        }
        const action = checkQuery(tree, file, node.initializer, fields.get('queryKey'), projections)
        const at = pending.indexOf(action)
        assert.ok(at >= 0, action)
        pending.splice(at, 1)
        bind(node.initializer)
      }
      node.forEachChild(visit)
    }
    visit(tree)
    assert.deepEqual(pending, [], file)
  }
  return sites
}

// For arbitrary arrays the detail selector observes only a length cutoff
// and membership of the first element in a finite set of string literals.
// Compare the accepted set, including the legacy dashboard, and require both
// live project projections to belong to it. A list key has no owner slot.
function detailSite() {
  const file = web + 'queries/mutations.ts'
  const dashboard = web + 'queries/use-project-dashboard.ts'
  const accepted = new Set()
  let site
  for (const { rule, tree } of proofSources([{ file }, { file: dashboard }])) {
    if (rule.file === dashboard) {
      const views = new Set(['overview', 'evidence'])
      function visit(n) {
        if (ts.isPropertyAssignment(n) && n.name.text === 'queryFn') {
          const fields = n.parent.properties.filter(p => p.name?.text === 'queryKey')
          assert.equal(fields.length, 1)
          const key = tuple(fields[0].initializer, expr => expr)
          assert.ok(key.length > 1 && key.every(part => !ts.isSpreadElement(part)))
          assert.ok(ts.isStringLiteral(key[0]) && accepted.has(key[0].text))
          // The owner slot keeps two projects' dashboards in separate cache entries.
          assert.equal(key[1].getText(tree), 'project?.id ?? null', 'A dashboard query key must name the project id second')
          assert.ok(ts.isStringLiteral(key.at(-1)) && views.delete(key.at(-1).text))
        }
        n.forEachChild(visit)
      }
      visit(tree)
      assert.equal(views.size, 0)
      continue
    }
    const fn = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'isProjectDetailQuery')
    assert.ok(fn.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) && !fn.asteriskToken
      && !fn.modifiers.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
    const [query] = fn.parameters
    assert.ok(fn.parameters.length === 1 && !query.initializer && !query.dotDotDotToken && !declarations(tree).has('Array'))
    function key(node) {
      assert.ok(ts.isPropertyAccessExpression(node) && name(node.expression) === name(query.name) && name(node.name) === 'queryKey')
    }
    const [guard, init, result] = fn.body.statements
    assert.ok(fn.body.statements.length === 3 && ts.isIfStatement(guard) && !guard.elseStatement)
    assert.ok(ts.isReturnStatement(guard.thenStatement) && guard.thenStatement.expression.kind === ts.SyntaxKind.FalseKeyword)
    const test = guard.expression
    assert.ok(ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    assert.ok(ts.isPrefixUnaryExpression(test.left) && test.left.operator === ts.SyntaxKind.ExclamationToken)
    key(method(test.left.operand, 'Array', 'isArray', 1)[0])
    const length = test.right
    assert.ok(ts.isBinaryExpression(length) && length.operatorToken.kind === ts.SyntaxKind.LessThanEqualsToken)
    assert.ok(ts.isPropertyAccessExpression(length.left) && name(length.left.name) === 'length')
    key(length.left.expression)
    assert.ok(ts.isNumericLiteral(length.right) && Number(length.right.text) === 1)
    const [head, read] = declaration(init)
    assert.ok(ts.isElementAccessExpression(read) && ts.isNumericLiteral(read.argumentExpression) && read.argumentExpression.text === '0')
    key(read.expression)
    function include(node) {
      if (ts.isParenthesizedExpression(node)) return include(node.expression)
      assert.ok(ts.isBinaryExpression(node))
      if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
        include(node.left)
        include(node.right)
      } else {
        assert.ok(node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && name(node.left) === head && ts.isStringLiteral(node.right))
        accepted.add(node.right.text)
      }
    }
    assert.ok(ts.isReturnStatement(result))
    include(result.expression)
    assert.deepEqual(accepted, new Set(['projects', 'project-dashboard-full']))
    site = { file, start: fn.getStart(tree) }
  }
  return site
}

export function webKeySites() {
  verifyInvalidations()
  return [...invalidationSites(), ...requestSites(), detailSite()]
}
