// The API declares the destination (body, query or header) and the wire
// keys. The method signature supplies independent symbols. Opaque records
// must arrive intact; for projections, account for every key and its guard.
// Assume ordinary stable data, standard built-ins and successful CLI parsing.
// This stops at the request options, before URL/JSON serialization.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { document } from './document.mjs'
import { call, declaration, declarations, method, name } from './syntax.mjs'

function unwrap(node) {
  while (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression
  return node
}

function literal(node, text) {
  assert.ok(ts.isStringLiteral(node) && node.text === text, text)
}

function empty(node) {
  assert.ok(ts.isObjectLiteralExpression(node) && !node.properties.length)
}

function source(node) {
  const expr = unwrap(node)
  return ts.isPropertyAccessExpression(expr)
    ? name(expr.expression) + (expr.questionDotToken ? '?.' : '.') + name(expr.name)
    : name(expr)
}

function compare(node, op) {
  assert.ok(ts.isBinaryExpression(node) && node.operatorToken.kind === op)
  return [node.left, node.right]
}

function defined(node, op = ts.SyntaxKind.ExclamationEqualsEqualsToken) {
  const [value, missing] = compare(node, op)
  assert.equal(name(missing), 'undefined')
  return source(value)
}

function nonempty(node) {
  const [size, zero] = compare(node, ts.SyntaxKind.GreaterThanToken)
  assert.ok(ts.isNumericLiteral(zero) && zero.text === '0')
  assert.ok(ts.isPropertyAccessExpression(size) && !size.questionDotToken && name(size.name) === 'length')
  return size.expression
}

// Conditional fields are omitted on exactly the missing-value branch.
// A truthiness guard would drop valid false or zero values.
function guarded(node, spread = false) {
  const reversed = ts.isBinaryExpression(node.condition) &&
    node.condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
  const fallback = reversed ? node.whenTrue : node.whenFalse
  if (spread) empty(fallback)
  else assert.equal(name(fallback), 'undefined')
  return {
    guard: reversed ? defined(node.condition, ts.SyntaxKind.EqualsEqualsEqualsToken) : defined(node.condition),
    value: reversed ? node.whenFalse : node.whenTrue,
  }
}

function single(node) {
  assert.ok(ts.isObjectLiteralExpression(node) && node.properties.length === 1)
  const [item] = node.properties
  assert.ok(ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item))
  return [item.name, item.initializer ?? item.name]
}

function headerHelper(fn) {
  assert.ok(ts.isMethodDeclaration(fn) && !fn.asteriskToken &&
    fn.modifiers?.every(m => m.kind === ts.SyntaxKind.PrivateKeyword))
  const [key, tag] = fn.parameters
  assert.equal(fn.parameters.length, 2)
  assert.ok(!key.initializer && !tag.initializer && !tag.dotDotDotToken)
  assert.equal(fn.body.statements.length, 1)
  const [result] = fn.body.statements
  assert.ok(ts.isReturnStatement(result) && ts.isObjectLiteralExpression(result.expression))
  const fields = result.expression.properties
  assert.equal(fields.length, 2)
  literal(fields[0].name, 'Idempotency-Key')
  assert.equal(name(fields[0].initializer), name(key.name))
  assert.ok(ts.isSpreadAssignment(fields[1]))
  const choice = unwrap(fields[1].expression)
  assert.ok(ts.isConditionalExpression(choice))
  const { guard, value } = guarded(choice, true)
  const [wire, symbol] = single(value)
  literal(wire, 'If-Match')
  assert.equal(guard, name(tag.name))
  assert.equal(name(symbol), guard)
}

const optIns = new Map([
  ['x-canonry-log-fields', 'OPERATIONAL_LOG_FIELDS_HEADER'],
  ['x-canonry-integration-schedules', 'INTEGRATION_SCHEDULES_HEADER'],
  ['x-canonry-schedule-kinds', 'SCHEDULE_KINDS_HEADER'],
  ['x-canonry-reviewer-match', 'GBP_REVIEWER_MATCH_HEADER'],
])

export function inputContracts(tree, client) {
  const symbols = declarations(tree)
  const trusted = new Set([...optIns.values(), 'OPERATIONAL_LOG_OPT_IN_CONTEXT_FIELDS',
    'KNOWN_SCHEDULE_KINDS', 'metricsWindowSchema', 'cdpScreenshotRequestSchema', 'parseCliInput'])
  for (const stmt of tree.statements.filter(ts.isImportDeclaration)) {
    if (stmt.importClause?.isTypeOnly) continue
    for (const spec of stmt.importClause?.namedBindings?.elements ?? []) {
      const id = name(spec.name)
      if (!trusted.delete(id)) continue
      assert.ok(!spec.isTypeOnly && !spec.propertyName && symbols.get(id) === 1, id)
      literal(stmt.moduleSpecifier, id === 'parseCliInput' ? './cli-error.js' : '@canonry/canonry-contracts')
    }
  }
  assert.equal(trusted.size, 0)
  for (const id of ['String', 'Object', 'undefined']) assert.ok(!symbols.has(id), id)
  const helpers = client.members.filter(m => m.name?.text === 'measurementDraftMutationHeaders')
  assert.equal(helpers.length, 1)
  headerHelper(helpers[0])
  const { paths, components } = document
  const inputs = new Map()
  for (const [path, routes] of Object.entries(paths)) {
    for (const [verb, route] of Object.entries(routes)) {
      const keys = where => new Set((route.parameters ?? []).filter(p => p.in === where).map(p => p.name))
      const body = route.requestBody?.content?.['application/json']?.schema
      const schema = body?.$ref ? components.schemas[body.$ref.split('/').at(-1)] : body
      inputs.set(verb.toUpperCase() + ' ' + path, { body: schema, query: keys('query'), headers: keys('header') })
    }
  }
  return inputs
}

function headers(node, expected) {
  assert.equal(!!node, !!expected.size)
  if (!node) return []
  const value = unwrap(node)
  if (expected.has('Idempotency-Key')) {
    const args = expected.has('If-Match') ? ['idempotencyKey', 'etag'] : ['idempotencyKey']
    assert.equal(expected.size, args.length)
    if (ts.isCallExpression(value)) {
      assert.ok(!value.questionDotToken && !value.expression.questionDotToken)
      assert.equal(value.expression.expression.kind, ts.SyntaxKind.ThisKeyword)
      assert.equal(name(value.expression.name), 'measurementDraftMutationHeaders')
      assert.deepEqual(value.arguments.map(name), args)
    } else {
      const [wire, key] = single(value)
      literal(wire, 'Idempotency-Key')
      assert.deepEqual([name(key)], args)
    }
    return args
  }
  assert.ok(ts.isObjectLiteralExpression(value))
  const sent = new Map(value.properties.map((property) => {
    assert.ok(ts.isPropertyAssignment(property) && ts.isComputedPropertyName(property.name))
    return [name(property.name.expression), property.initializer]
  }))
  assert.equal(sent.size, value.properties.length)
  assert.deepEqual([...sent.keys()].sort(), [...expected].map(header => optIns.get(header)).sort())
  for (const header of expected) {
    const opt = sent.get(optIns.get(header))
    if (header === 'x-canonry-log-fields') literal(method(opt, 'OPERATIONAL_LOG_OPT_IN_CONTEXT_FIELDS', 'join', 1)[0], ',')
    else if (header === 'x-canonry-schedule-kinds') assert.equal(name(opt), 'KNOWN_SCHEDULE_KINDS')
    else literal(opt, 'true')
  }
  return []
}

// Destructuring preserves field names even when a local alias changes.
function bindings(pattern) {
  assert.ok(ts.isObjectBindingPattern(pattern))
  const fields = new Map()
  for (const item of pattern.elements) {
    const field = item.dotDotDotToken ? '...' : name(item.propertyName ?? item.name)
    assert.ok(!fields.has(field))
    if (item.initializer) {
      const defaults = { maxNodes: '25', maxEdges: '50' }
      assert.ok(ts.isNumericLiteral(item.initializer) && item.initializer.text === defaults[field])
    }
    fields.set(field, name(item.name))
  }
  return fields
}

function localBindings(stmt, input) {
  assert.ok(ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Const))
  const list = stmt.declarationList.declarations
  assert.equal(list.length, 1)
  assert.equal(name(list[0].initializer), input)
  return bindings(list[0].name)
}

function csv(node, from, optional) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === 1)
  assert.equal(name(node.expression.name), 'join')
  assert.equal(!!node.expression.questionDotToken, optional)
  assert.equal(source(node.expression.expression), from)
  literal(node.arguments[0], ',')
}

function mappings(node) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === 1)
  const target = node.expression
  assert.ok(target.questionDotToken && name(target.name) === 'map' && source(target.expression) === 'options.map')
  const [fn] = node.arguments
  assert.ok(ts.isArrowFunction(fn) && !fn.modifiers?.length && fn.parameters.length === 1)
  const args = bindings(fn.parameters[0].name)
  const result = fn.body
  assert.ok(ts.isTemplateExpression(result) && !result.head.text && result.templateSpans.length === 2)
  const [field, slug] = result.templateSpans
  assert.equal(name(field.expression), args.get('field'))
  assert.equal(name(slug.expression), args.get('slug'))
  assert.equal(field.literal.text, '=')
  assert.equal(slug.literal.text, '')
}

const flags = new Map([
  ['shareOfVoice', '1'], ['excludeCrawlers', '1'], ['includeProbe', '1'],
  ['include-in-progress', 'true'], ['ownable', 'true'], ['dismissed', 'true'],
])

function projection(id, key, input, node, guard) {
  if (ts.isConditionalExpression(node) && ts.isBinaryExpression(node.condition) && key !== 'anchor' && !(id === 'listRuns' && key === 'includeProbe')) {
    assert.ok(!guard)
    const choice = guarded(node)
    return projection(id, key, input, choice.value, choice.guard)
  }
  if (guard) assert.equal(guard, input, key)
  const from = guard ? input.replace('?.', '.') : input
  if (flags.has(key) || key === 'anchor' || key === 'includeByQuery' || key === 'targets') {
    assert.ok(ts.isConditionalExpression(node), key)
    if (key === 'anchor') {
      const [flag, off] = compare(node.condition, ts.SyntaxKind.EqualsEqualsEqualsToken)
      assert.equal(source(flag), from)
      assert.equal(off.kind, ts.SyntaxKind.FalseKeyword)
    } else if (id === 'listRuns' && key === 'includeProbe') {
      const [flag, absent] = compare(node.condition, ts.SyntaxKind.EqualsEqualsEqualsToken)
      assert.equal(source(flag), from)
      assert.equal(name(absent), 'undefined')
      assert.equal(name(node.whenTrue), 'undefined')
      assert.ok(ts.isConditionalExpression(node.whenFalse))
      assert.equal(source(node.whenFalse.condition), from)
      literal(node.whenFalse.whenTrue, '1')
      literal(node.whenFalse.whenFalse, '0')
      return
    } else assert.equal(source(node.condition), from)
    if (key === 'targets') {
      assert.ok(ts.isArrayLiteralExpression(node.whenTrue) && node.whenTrue.elements.length === 1)
      literal(node.whenTrue.elements[0], 'chatgpt')
    } else literal(node.whenTrue, flags.get(key) ?? (key === 'anchor' ? 'false' : 'true'))
    if (key === 'includeByQuery') {
      assert.ok(guard)
      literal(node.whenFalse, 'false')
    } else assert.equal(name(node.whenFalse), 'undefined')
  } else if (key === 'map') mappings(node)
  else if (key === 'signals' || key === 'state') csv(node, from, true)
  else if (id === 'getAnalyticsReport' && key === 'window') {
    const [schema, value, label] = call(node, 'parseCliInput', 3)
    method(schema, 'metricsWindowSchema', 'optional', 0)
    assert.ok(ts.isStringLiteral(label))
    assert.equal(source(value), from)
  } else if (ts.isCallExpression(node)) {
    assert.ok(['limit', 'offset', 'minProbeHits', 'days', 'negative', 'selected', 'newInLatest'].includes(key))
    if (node.expression.text === 'String') {
      assert.ok(guard)
      assert.equal(source(call(node, 'String', 1)[0]), from)
    } else {
      assert.ok(node.expression.questionDotToken && !node.questionDotToken && node.arguments.length === 0)
      assert.equal(name(node.expression.name), 'toString')
      assert.equal(source(node.expression.expression), from)
    }
  } else assert.equal(source(node), from, key)
}

// Lower the imperative GBP query builders as guarded writes to a fresh
// object. Composition with the outer nonempty test cannot drop a field.
function gbp(prior, value, expected) {
  const [query, init] = declaration(prior.shift())
  empty(init)
  assert.ok(ts.isConditionalExpression(value))
  assert.equal(name(method(nonempty(value.condition), 'Object', 'keys', 1)[0]), query)
  assert.equal(source(value.whenTrue), query)
  assert.equal(name(value.whenFalse), 'undefined')
  for (const statement of prior) {
    assert.ok(ts.isIfStatement(statement) && !statement.elseStatement && ts.isExpressionStatement(statement.thenStatement))
    const [target, rhs] = compare(statement.thenStatement.expression, ts.SyntaxKind.EqualsToken)
    assert.equal(name(target.expression), query)
    const key = name(target.name)
    assert.ok(expected.delete(key), key)
    const text = key === 'locationName' || key === 'metric'
    const when = text ? source(statement.expression) : defined(statement.expression)
    assert.equal(when, 'opts?.' + key)
    const expr = text ? rhs : call(rhs, 'String', 1)[0]
    assert.equal(source(expr), 'opts.' + key)
  }
  assert.equal(expected.size, 0)
}

function memory(stmt, value, queryGuard) {
  const [query, init] = declaration(stmt)
  assert.equal(name(value), query)
  assert.equal(name(queryGuard), query)
  assert.ok(ts.isConditionalExpression(init))
  const [opts, present] = compare(init.condition, ts.SyntaxKind.AmpersandAmpersandToken)
  assert.equal(name(opts), 'opts')
  const tests = compare(unwrap(present), ts.SyntaxKind.BarBarToken)
  assert.deepEqual(new Set(tests.map(n => defined(n))), new Set(['opts.q', 'opts.limit']))
  assert.equal(name(init.whenFalse), 'undefined')
  return init.whenTrue
}

function searchKinds(stmt) {
  const [kinds, init] = declaration(stmt)
  assert.ok(ts.isConditionalExpression(init))
  const [array, count] = compare(init.condition, ts.SyntaxKind.AmpersandAmpersandToken)
  assert.equal(source(array), 'opts.kinds')
  assert.equal(source(nonempty(count)), 'opts.kinds')
  csv(init.whenTrue, 'opts.kinds', false)
  assert.equal(name(init.whenFalse), 'undefined')
  return kinds
}

function screenshot(stmt, inputs) {
  const [parsed, init] = declaration(stmt)
  const [schema, args, label] = call(init, 'parseCliInput', 3)
  assert.equal(name(schema), 'cdpScreenshotRequestSchema')
  assert.ok(ts.isObjectLiteralExpression(args) && ts.isStringLiteral(label))
  const remaining = new Set(inputs.keys())
  for (const arg of args.properties) {
    assert.ok(ts.isShorthandPropertyAssignment(arg) && remaining.delete(name(arg.name)))
    inputs.set(name(arg.name), parsed + '.' + name(arg.name))
  }
  assert.equal(remaining.size, 0)
}

// The API declares wire keys, but callers supply these groups positionally.
// Check the input order before matching keys, independently of object order.
// Path parameters and trailing headers/signals have their own slot checks.
const payloadOrder = new Map([
  ['generateQueries', ['provider', 'count']],
  ['generateKeywords', ['provider', 'count']],
  ['setQueryTopicAssignments', ['topic', 'queries']],
  ['putQueries', ['queries', 'expectedQueries']],
  ['webAnalyticsDisconnect', ['targetKey', 'expectedRevision']],
  ['appendCompetitors', ['competitors', 'acknowledgeBulkAdd']],
  ['getMeasurementReport', ['revision', 'runId', 'queryClass']],
  ['listRuns', ['limit', 'kind', 'status', 'excludeKind', 'excludeKinds', 'since', 'until', 'includeProbe']],
  ['getTimeline', ['location', 'limit']],
  ['getSnapshotDiff', ['run1', 'run2']],
  ['getAnalyticsMetrics', ['window', 'queryClass', 'topic']],
  ['deleteSchedule', ['kind', 'expectedUpdatedAt']],
  ['getGbpLocalPostAttempt', ['attemptId', 'packageId']],
  ['cdpScreenshot', ['query', 'targets']],
  ['wordpressPage', ['slug', 'env']],
  ['wordpressSchema', ['slug', 'env']],
  ['getVisibilityCompare', ['from', 'to', 'selection']],
])

function sources(params, fields) {
  const inputs = new Map()
  function add(key, value) {
    assert.ok(!inputs.has(key), key)
    inputs.set(key, value)
  }
  for (const param of params) {
    if (ts.isObjectBindingPattern(param.name)) {
      for (const [key, symbol] of bindings(param.name)) add(key, symbol)
      continue
    }
    const symbol = name(param.name)
    if (param.type && ts.isTypeLiteralNode(param.type)) {
      for (const member of param.type.members) {
        const key = name(member.name)
        const wire = key.replace(/[A-Z]/g, c => '-' + c.toLowerCase())
        add(fields.has(wire) ? wire : key, symbol + (param.questionToken ? '?.' : '.') + key)
      }
    } else if (symbol === 'query' && param.type && ts.isTypeReferenceNode(param.type)) {
      for (const key of fields) add(key, 'query.' + key)
    } else add(symbol === 'searchQuery' ? 'query' : symbol, symbol)
  }
  return inputs
}

function spreadField(choice) {
  assert.ok(ts.isConditionalExpression(choice))
  if (ts.isBinaryExpression(choice.condition)) {
    const { guard, value } = guarded(choice, true)
    return [...single(value), guard]
  }
  const [key, value] = single(choice.whenTrue)
  assert.ok(['window', 'startDate', 'endDate'].includes(name(key)))
  empty(choice.whenFalse)
  return [key, value, source(choice.condition)]
}

function project(id, record, inputs, fields, outer, spread) {
  assert.ok(ts.isObjectLiteralExpression(record))
  if (outer) assert.equal(fields.size, 1)
  for (const prop of record.properties) {
    let key, value, guard
    if (ts.isSpreadAssignment(prop)) {
      const expr = unwrap(prop.expression)
      if (ts.isIdentifier(expr)) {
        assert.equal(name(expr), spread)
        spread = undefined
        continue
      }
      const conditional = spreadField(expr)
      key = conditional[0]
      value = conditional[1]
      guard = conditional[2]
    } else {
      assert.ok(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop))
      key = prop.name
      value = prop.initializer ?? prop.name
    }
    const wire = ts.isStringLiteral(key) ? key.text : name(key)
    assert.ok(fields.delete(wire) && inputs.has(wire), wire)
    assert.ok(!spread, 'A later spread can overwrite ' + wire)
    if (wire === 'advanceToNow' || wire === 'apply') {
      assert.ok(!guard && !outer && value.kind === ts.SyntaxKind.TrueKeyword)
    } else {
      assert.ok(!outer || !guard)
      projection(id, wire, inputs.get(wire), value, outer ?? guard)
    }
    inputs.delete(wire)
  }
  assert.equal(spread, undefined)
  assert.deepEqual([...fields], [])
  assert.deepEqual([...inputs.keys()], [])
}

export function verifyInputs(fn, pathSize, options, queryGuard, prior, contract) {
  const id = name(fn.name)
  const params = fn.parameters.slice(pathSize)
  for (const param of params) {
    assert.ok(!param.dotDotDotToken)
    if (param.initializer) {
      if (id === 'webAnalyticsStatus' && name(param.name) === 'includeConflicts') {
        assert.equal(param.initializer.kind, ts.SyntaxKind.FalseKeyword)
      } else empty(param.initializer)
    }
  }
  const extra = headers(options.get('headers'), contract.headers)
  if (options.has('signal')) {
    assert.equal(name(options.get('signal')), 'signal')
    extra.push('signal')
  }
  for (const arg of extra.reverse()) assert.equal(name(params.pop().name), arg)
  const noRedirect = ['getGbpReviewReplyAttempt', 'replyToGbpReview'].includes(id)
  assert.equal(options.has('redirect'), noRedirect)
  if (noRedirect) literal(options.get('redirect'), 'error')

  // PUT schedule takes kind in the body. Its optional query alias is
  // for legacy callers; sending both could silently change precedence.
  if (id === 'putSchedule') {
    assert.ok(contract.body.properties.kind && contract.query.delete('kind'))
  }
  const body = !!contract.body
  assert.equal(options.has('body'), body)
  assert.equal(options.has('query'), !!contract.query.size)
  assert.ok(!body || !contract.query.size)
  if (!body && !contract.query.size) {
    assert.ok(!params.length && !prior.length)
    return
  }
  let value = unwrap(options.get(body ? 'body' : 'query'))
  const fields = body ? new Set(Object.keys(contract.body.properties ?? {})) : contract.query
  if (id === 'listGbpMetrics' || id === 'listGbpReviews') {
    assert.ok(!queryGuard && params.length === 1 && name(params[0].name) === 'opts')
    assert.deepEqual(new Set(sources(params, fields).keys()), fields)
    return gbp(prior, value, fields)
  }
  if (id === 'listAgentMemory') {
    value = memory(prior.shift(), value, queryGuard)
    queryGuard = undefined
  }
  if (id === 'triggerRun' || id === 'triggerSiteAudit') {
    const field = id === 'triggerRun' ? 'previewToken' : 'expectedMainDomain'
    const stmt = prior.shift()
    assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isExpressionStatement(stmt.thenStatement))
    assert.equal(defined(stmt.expression), 'body?.' + field)
    const awaited = stmt.thenStatement.expression
    assert.ok(ts.isAwaitExpression(awaited) && ts.isCallExpression(awaited.expression))
    assert.ok(ts.isPropertyAccessExpression(awaited.expression.expression)
      && awaited.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword
      && name(awaited.expression.expression.name) === 'requireReviewField'
      && awaited.expression.arguments.length === 1)
    literal(awaited.expression.arguments[0], field)
  }
  if (id === 'gaConnect' || id === 'gaDisconnect') {
    const stmt = prior.shift()
    assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isExpressionStatement(stmt.thenStatement))
    assert.equal(defined(stmt.expression), id === 'gaConnect' ? 'body.expectedRevision' : 'expectedRevision')
    const awaited = stmt.thenStatement.expression
    assert.ok(ts.isAwaitExpression(awaited) && ts.isCallExpression(awaited.expression))
    assert.ok(ts.isPropertyAccessExpression(awaited.expression.expression)
      && awaited.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword
      && name(awaited.expression.expression.name) === 'requireGaRevisionSupport'
      && awaited.expression.arguments.length === 1
      && name(awaited.expression.arguments[0]) === 'project')
  }
  if (id === 'webAnalyticsDisconnect') {
    const stmt = prior.shift()
    assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isBlock(stmt.thenStatement))
    assert.equal(defined(stmt.expression), 'expectedRevision')
    const stmts = stmt.thenStatement.statements
    assert.equal(stmts.length, 5)
    const [scopeName, scopeInit] = declaration(stmts[0])
    assert.equal(scopeName, 'scope')
    const [scopeLeft, scopeRight] = compare(scopeInit, ts.SyntaxKind.QuestionQuestionToken)
    assert.equal(name(scopeLeft), 'targetKey')
    assert.equal(scopeRight.kind, ts.SyntaxKind.NullKeyword)
    const [statusName, statusInit] = declaration(stmts[1])
    assert.equal(statusName, 'status')
    assert.ok(ts.isAwaitExpression(statusInit) && ts.isCallExpression(statusInit.expression))
    assert.ok(ts.isPropertyAccessExpression(statusInit.expression.expression)
      && statusInit.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword
      && name(statusInit.expression.expression.name) === 'webAnalyticsStatus'
      && statusInit.expression.arguments.length === 2
      && name(statusInit.expression.arguments[0]) === 'project'
      && statusInit.expression.arguments[1].kind === ts.SyntaxKind.TrueKeyword)
    const [currentName, currentInit] = declaration(stmts[2])
    assert.equal(currentName, 'current')
    assert.ok(ts.isCallExpression(currentInit) && ts.isPropertyAccessExpression(currentInit.expression)
      && name(currentInit.expression.name) === 'find'
      && ts.isPropertyAccessExpression(currentInit.expression.expression)
      && name(currentInit.expression.expression.expression) === 'status'
      && name(currentInit.expression.expression.name) === 'connections'
      && currentInit.arguments.length === 1 && ts.isArrowFunction(currentInit.arguments[0]))
    const finder = currentInit.arguments[0]
    assert.equal(finder.parameters.length, 1)
    const itemName = name(finder.parameters[0].name)
    const [matchProv, matchKey] = compare(finder.body, ts.SyntaxKind.AmpersandAmpersandToken)
    const [provLeft, provRight] = compare(matchProv, ts.SyntaxKind.EqualsEqualsEqualsToken)
    assert.equal(source(provLeft), itemName + '.provider')
    assert.equal(name(provRight), 'provider')
    const [keyLeft, keyRight] = compare(matchKey, ts.SyntaxKind.EqualsEqualsEqualsToken)
    assert.equal(source(keyLeft), itemName + '.targetKey')
    assert.equal(name(keyRight), 'scope')
    const missing = stmts[3]
    assert.ok(ts.isIfStatement(missing) && !missing.elseStatement && ts.isBlock(missing.thenStatement))
    assert.ok(ts.isPrefixUnaryExpression(missing.expression)
      && missing.expression.operator === ts.SyntaxKind.ExclamationToken
      && name(missing.expression.operand) === 'current')
    assert.equal(missing.thenStatement.statements.length, 2)
    const [absentCheck, missingThrow] = missing.thenStatement.statements
    assert.ok(ts.isIfStatement(absentCheck) && !absentCheck.elseStatement && ts.isReturnStatement(absentCheck.thenStatement))
    const [revLeft, revRight] = compare(absentCheck.expression, ts.SyntaxKind.EqualsEqualsEqualsToken)
    assert.equal(name(revLeft), 'expectedRevision')
    literal(revRight, 'absent')
    assert.ok(ts.isObjectLiteralExpression(absentCheck.thenStatement.expression)
      && absentCheck.thenStatement.expression.properties.length === 3)
    const [retProv, retKey, retDisc] = absentCheck.thenStatement.expression.properties
    assert.ok(ts.isShorthandPropertyAssignment(retProv) && name(retProv.name) === 'provider')
    assert.ok(ts.isPropertyAssignment(retKey) && name(retKey.name) === 'targetKey' && name(retKey.initializer) === 'scope')
    assert.ok(ts.isPropertyAssignment(retDisc) && name(retDisc.name) === 'disconnected' && retDisc.initializer.kind === ts.SyntaxKind.FalseKeyword)
    assert.ok(ts.isThrowStatement(missingThrow))
    const noRev = stmts[4]
    assert.ok(ts.isIfStatement(noRev) && !noRev.elseStatement && ts.isBlock(noRev.thenStatement))
    assert.ok(ts.isPrefixUnaryExpression(noRev.expression)
      && noRev.expression.operator === ts.SyntaxKind.ExclamationToken
      && source(noRev.expression.operand) === 'current.revision')
    assert.equal(noRev.thenStatement.statements.length, 1)
    assert.ok(ts.isThrowStatement(noRev.thenStatement.statements[0]))
  }
  if (id === 'replyToGbpReview') {
    const [, failure] = declaration(prior.shift())
    assert.ok(ts.isArrowFunction(failure))
    const result = prior.shift()
    assert.ok(ts.isVariableStatement(result) && result.declarationList.declarations.length === 1)
    const [local] = result.declarationList.declarations
    assert.ok(ts.isIdentifier(local.name) && !local.initializer)
  }
  const fallbackBody = ts.isBinaryExpression(value)
  if (fallbackBody) {
    const [input, fallback] = compare(value, ts.SyntaxKind.QuestionQuestionToken)
    assert.ok(body && params[0].questionToken)
    empty(fallback)
    value = input
  }
  if (ts.isIdentifier(value)) {
    assert.ok(!prior.length && !queryGuard && params.length === 1)
    const [param] = params
    if (body) assert.equal(fallbackBody, !!param.questionToken)
    const symbol = name(param.name)
    assert.equal(name(value), symbol)
    assert.ok((body ? ['body', 'request', 'config', 'plan'] : ['query', 'request', 'params', 'opts']).includes(symbol))
    assert.ok(!['getAnswerability', 'getUnresolvedAdsOperations', 'previewWebflowOnboarding'].includes(id))
    if (!body && ts.isTypeLiteralNode(param.type)) {
      assert.deepEqual(new Set(param.type.members.map(member => name(member.name))), fields)
      for (const key of fields) assert.ok(!flags.has(key) && !['includeByQuery', 'anchor'].includes(key), key)
    }
    return
  }

  if (id === 'putQueries') {
    assert.ok(!prior.length && !queryGuard && body && Array.isArray(contract.body.oneOf) && contract.body.oneOf.length === 2)
    const inputs = sources(params, new Set())
    assert.deepEqual([...inputs.keys()], payloadOrder.get(id), 'Payload argument order for ' + id)
    assert.ok(!params[0].questionToken && params[1].questionToken)
    assert.ok(ts.isConditionalExpression(value))
    const reversed = ts.isBinaryExpression(value.condition)
      && value.condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
    const guard = defined(value.condition, reversed ? ts.SyntaxKind.EqualsEqualsEqualsToken : ts.SyntaxKind.ExclamationEqualsEqualsToken)
    assert.equal(guard, 'expectedQueries')
    const plain = unwrap(reversed ? value.whenTrue : value.whenFalse)
    const guardedReplace = unwrap(reversed ? value.whenFalse : value.whenTrue)
    const [plainVariant, replaceVariant] = contract.body.oneOf
    project(id, plain, new Map([['queries', 'queries']]), new Set(Object.keys(plainVariant.properties)))
    project(id, guardedReplace, new Map([['replacement', 'queries'], ['expectedQueries', 'expectedQueries']]), new Set(Object.keys(replaceVariant.properties)))
    return
  }
  const inputs = sources(params, fields)
  if (params.length > 1 || payloadOrder.has(id)) {
    assert.deepEqual([...inputs.keys()], payloadOrder.get(id), 'Payload argument order for ' + id)
  }
  let spread
  if (id === 'getAnalyticsReport' || id === 'listAllRuns') {
    const locals = localBindings(prior.shift(), name(params[0].name))
    spread = locals.get('...')
    for (const key of inputs.keys()) {
      if (locals.has(key)) inputs.set(key, locals.get(key))
      else {
        assert.ok(spread && key !== 'includeProbe')
        fields.delete(key)
        inputs.delete(key)
      }
    }
  }
  if (id === 'searchProject') inputs.set('kinds', searchKinds(prior.shift()))
  if (id === 'cdpScreenshot') screenshot(prior.shift(), inputs)
  if (id === 'trafficReset') inputs.set('advanceToNow', true)
  if (id === 'getVisibilityCompare') {
    assert.ok(inputs.delete('selection'))
    spread = 'selection'
    for (const key of ['scope', 'scopeKey', 'marketKey', 'provider', 'location']) assert.ok(fields.delete(key))
  }
  if (id === 'previewWebflowOnboarding' || id === 'applyWebflowOnboarding') {
    assert.ok(inputs.delete('options'))
    spread = 'options'
    for (const key of ['collection', 'structuredData']) assert.ok(fields.delete(key))
    if (body) {
      assert.ok(fields.delete('map'))
      inputs.set('apply', true)
    } else inputs.set('map', 'options.map')
  }
  assert.equal(prior.length, 0)
  if (id === 'getUnresolvedAdsOperations') assert.ok(ts.isConditionalExpression(value))
  if (ts.isConditionalExpression(value)) {
    assert.ok(!queryGuard)
    if (id === 'listGbpLocations') {
      const choice = guarded(value)
      return project(id, unwrap(choice.value), inputs, fields, choice.guard)
    }
    if (id === 'backlinksExtract') empty(value.whenFalse)
    else assert.equal(name(value.whenFalse), 'undefined')
    if (id === 'getUnresolvedAdsOperations') assert.equal(name(value.condition), 'query')
    else queryGuard = value.condition
    value = unwrap(value.whenTrue)
  }
  let guard
  if (queryGuard) {
    if (ts.isBinaryExpression(queryGuard)) guard = defined(queryGuard)
    else {
      assert.ok(['locationName', 'release', 'kind', 'window', 'targetKey', 'includeConflicts'].includes([...fields][0]))
      guard = source(queryGuard)
    }
  }
  if (id === 'listAgentMemory') {
    for (const [key, input] of inputs) inputs.set(key, input.replace('?.', '.'))
  }
  project(id, value, inputs, fields, guard, spread)
}
