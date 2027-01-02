// Project the provider loop onto an arbitrary key. Set iteration visits
// each key once and writes to distinct keys of a null-prototype record.
// The input is the ordered output of logicalSweeps with pure classifiers.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { MODEL_ATTRIBUTION_EVENT_LIMIT as limit } from '../../packages/contracts/src/index.ts'
import { proofSources } from './sources.mjs'
import { binary, call, declaration, declarations, method, name } from './syntax.mjs'

export const attributionRules = [{ file: 'packages/api-routes/src/analytics-model-attribution.ts', name: 'buildModelAttribution' }]
export const attributionLemmas = ['AttributionHistory', 'AttributionRetention']

function field(node, key) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken && name(node.name) === key)
  return node.expression
}

function index(node) {
  assert.ok(ts.isElementAccessExpression(node) && !node.questionDotToken && name(node.argumentExpression) === 'provider')
  return node.expression
}

function local(node, key) {
  const [id, value] = declaration(node)
  assert.equal(id, key)
  return value
}

function variable(node, key) {
  assert.ok(ts.isVariableStatement(node) && node.declarationList.flags & ts.NodeFlags.Let)
  const [item] = node.declarationList.declarations
  assert.ok(node.declarationList.declarations.length === 1 && name(item.name) === key)
  return item.initializer
}

function assignment(node) {
  assert.ok(ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression))
  assert.equal(node.expression.operatorToken.kind, ts.SyntaxKind.EqualsToken)
  return node.expression
}

function loop(node, item, count) {
  assert.ok(ts.isForOfStatement(node) && !node.awaitModifier)
  const list = node.initializer
  assert.ok(ts.isVariableDeclarationList(list) && list.flags & ts.NodeFlags.Const && list.declarations.length === 1)
  assert.ok(name(list.declarations[0].name) === item && !list.declarations[0].initializer)
  const body = ts.isBlock(node.statement) ? node.statement.statements : [node.statement]
  assert.equal(body.length, count)
  return [...body]
}

function branch(node) {
  assert.ok(ts.isIfStatement(node) && !node.elseStatement && ts.isBlock(node.thenStatement))
  assert.equal(node.thenStatement.statements.length, 1)
  return node.thenStatement.statements[0]
}

function fields(obj, keys) {
  assert.ok(ts.isObjectLiteralExpression(obj) && obj.properties.length === keys.length)
  return keys.map((key, i) => {
    const prop = obj.properties[i]
    if (!key) {
      assert.ok(ts.isSpreadAssignment(prop) && ts.isParenthesizedExpression(prop.expression))
      const choice = prop.expression.expression
      assert.ok(ts.isConditionalExpression(choice))
      fields(choice.whenFalse, [])
      return choice
    }
    assert.ok(ts.isPropertyAssignment(prop) || (ts.isShorthandPropertyAssignment(prop) && !prop.objectAssignmentInitializer))
    assert.equal(name(prop.name), key)
    return prop.initializer ?? prop.name
  })
}

function bool(node) {
  assert.ok(node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword)
  return node.kind === ts.SyntaxKind.TrueKeyword ? 'true' : 'false'
}

function state(node) {
  assert.ok(['previous', 'state'].includes(name(node)))
  return name(node) === 'previous' ? 'scan.previous.value' : 'state'
}

function guard(node) {
  if (ts.isParenthesizedExpression(node)) return guard(node.expression)
  if (ts.isBinaryExpression(node)) {
    assert.ok(['&&', '||'].includes(node.operatorToken.getText()))
    return binary(node, guard)
  }
  if (ts.isPrefixUnaryExpression(node)) {
    assert.equal(node.operator, ts.SyntaxKind.ExclamationToken)
    return '!(' + guard(node.operand) + ')'
  }
  if (ts.isCallExpression(node)) return 'w.same(' + call(node, 'modelEvidenceStatesEqual', 2).map(state).join(', ') + ')'
  const symbols = new Map([
    ['values', '(p in x.states)'], ['previous', 'scan.previous.Some?'],
    ['previousIsAnchor', 'scan.anchored'], ['latestObservation', 'scan.latest.Some?'],
    ['anchorObservedAt', '(scan.stamp.Some? && scan.stamp.value != "")'],
  ])
  const result = symbols.get(name(node))
  assert.ok(result)
  return result
}

function own(node, key, date = false) {
  assert.ok(ts.isConditionalExpression(node) && name(node.whenFalse) === 'undefined')
  const check = node.condition
  assert.ok(ts.isBinaryExpression(check) && check.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  const [object, provider] = method(check.right, 'Object', 'hasOwn', 2)
  assert.equal(name(provider), 'provider')
  if (date) {
    assert.ok(ts.isBinaryExpression(check.left) && check.left.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    assert.equal(name(check.left.left), 'previousIsAnchor')
  }
  for (const access of [date ? check.left.right : check.left, object, index(node.whenTrue)]) {
    assert.equal(name(field(access, key)), 'input')
  }
  return date ? '(if anchored then w.stamp else None)' : 'w.anchor'
}

function time(node) {
  if (ts.isCallExpression(node)) {
    const [arg] = method(node, 'input', 'bucketStartFor', 1)
    assert.equal(name(field(arg, 'observedAt')), 'sweep')
    return 'x.bucket'
  }
  assert.equal(name(field(node, 'observedAt')), 'sweep')
  return 'x.at'
}

function append(node) {
  const stmt = branch(node)
  assert.ok(ts.isExpressionStatement(stmt))
  const [event] = method(stmt.expression, 'events', 'push', 1)
  const [at, bucket, from, to, anchor] = fields(event, ['observedAt', 'bucketStartDate', 'from', 'to', null])
  const [flag, date] = fields(anchor.whenTrue, ['fromPreWindowAnchor', null])
  const [stamp] = fields(date.whenTrue, ['anchorObservedAt'])
  assert.equal(name(stamp), 'anchorObservedAt')
  return `if ${guard(node.expression)} then scan.events + [
    AttributionEvent(${time(at)}, ${time(bucket)}, ${state(from)}, ${state(to)},
      if ${guard(anchor.condition)} then Some(${bool(flag)}) else None,
      if ${guard(anchor.condition)} && ${guard(date.condition)} then scan.stamp else None)] else scan.events`
}

function scan(steps) {
  const [anchor, flag, stamp, latest, init, each] = steps
  const prev = own(variable(anchor, 'previous'), 'anchors')
  const test = variable(flag, 'previousIsAnchor')
  assert.ok(ts.isBinaryExpression(test) && name(test.left) === 'previous' && name(test.right) === 'undefined')
  assert.ok(['===', '!=='].includes(test.operatorToken.getText()))
  const initial = binary(test, node => name(node) === 'previous' ? prev : 'None')
  const date = own(local(stamp, 'anchorObservedAt'), 'anchorObservedAt', true)
  assert.equal(variable(latest, 'latestObservation'), undefined)
  const events = local(init, 'events')
  assert.ok(ts.isArrayLiteralExpression(events) && !events.elements.length)
  const [read, skip, classify, emit, ...updates] = loop(each, 'sweep', 7)
  assert.equal(name(each.expression), 'sweeps')
  const get = local(read, 'values')
  assert.ok(ts.isCallExpression(get) && !get.questionDotToken && get.arguments.length === 1)
  assert.equal(name(field(field(get.expression, 'get'), 'byProvider')), 'sweep')
  assert.equal(name(get.arguments[0]), 'provider')
  assert.ok(ts.isIfStatement(skip) && !skip.elseStatement && ts.isContinueStatement(skip.thenStatement) && !skip.thenStatement.label)
  assert.equal(name(call(local(classify, 'state'), 'classify', 1)[0]), 'values')
  const writes = updates.map(assignment)
  assert.deepEqual(writes.map(w => name(w.left)), ['previous', 'previousIsAnchor', 'latestObservation'])
  const [next, clear, point] = writes.map(w => w.right)
  const [at, value] = fields(point, ['observedAt', 'state'])
  // latestObservation is written after previous. Only read the current state.
  assert.equal(name(value), 'state')
  return `
ghost function AttributionFold(xs: seq<AttributionSweep>, p: string, w: AttributionInput): AttributionScan
  decreases |xs|
{
  if |xs| == 0 then
    var anchored := ${initial};
    AttributionScan(${prev}, anchored, ${date}, None, [])
  else
    var scan := AttributionFold(xs[..|xs|-1], p, w);
    var x := xs[|xs|-1];
    if ${guard(skip.expression)} then scan else
    var state := x.states[p];
    var changes := ${append(emit)};
    AttributionScan(Some(${state(next)}), ${bool(clear)}, scan.stamp, Some(AttributionPoint(${time(at)}, ${state(value)})), changes)
}
`
}

function count(node) {
  if (ts.isIdentifier(node)) {
    assert.equal(name(node), 'MODEL_ATTRIBUTION_EVENT_LIMIT')
    return 'AttributionLimit()'
  }
  assert.equal(name(field(node, 'length')), 'events')
  return '|scan.events|'
}

function retained(node) {
  if (ts.isIdentifier(node)) {
    assert.equal(name(node), 'events')
    return 'scan.events'
  }
  const [start] = method(node, 'events', 'slice', 1)
  assert.ok(ts.isPrefixUnaryExpression(start) && start.operator === ts.SyntaxKind.MinusToken)
  return 'scan.events[|scan.events| - ' + count(start.operand) + '..]'
}

function publish(node) {
  const write = assignment(branch(node))
  assert.equal(name(index(write.left)), 'attribution')
  const [latest, events, total, missing] = fields(write.right, ['latestObservation', 'events', 'eventTotal', null])
  assert.equal(name(latest), 'latestObservation')
  assert.ok(ts.isConditionalExpression(events) && ts.isBinaryExpression(events.condition))
  const { left, operatorToken, right } = events.condition
  const op = operatorToken.getText()
  assert.ok(['>', '<', '>=', '<='].includes(op))
  const check = missing.condition
  assert.ok(ts.isCallExpression(check) && !check.questionDotToken && check.arguments.length === 1)
  assert.ok(ts.isPropertyAccessExpression(check.expression) && check.expression.questionDotToken && name(check.expression.name) === 'has')
  assert.equal(name(field(check.expression.expression, 'anchorUnavailable')), 'input')
  assert.equal(name(check.arguments[0]), 'provider')
  const [flag] = fields(missing.whenTrue, ['anchorUnavailable'])
  return `
ghost function AttributionLimit(): nat { ${limit} }
ghost function PublishedAttribution(xs: seq<AttributionSweep>, p: string, w: AttributionInput): Option<AttributionEntry> {
  if p !in AttributionProviders(xs) then None else
  var scan := AttributionFold(xs, p, w);
  if ${guard(node.expression)} then
    Some(AttributionEntry(scan.latest.value,
      if ${count(left)} ${op} ${count(right)} then ${retained(events.whenTrue)} else ${retained(events.whenFalse)},
      ${count(total)}, if w.unavailable then Some(${bool(flag)}) else None))
  else None
}
`
}

function providers(init, collect, outer) {
  const set = local(init, 'providerNames')
  assert.ok(ts.isNewExpression(set) && name(set.expression) === 'Set' && set.arguments?.length === 0)
  const [inner] = loop(collect, 'sweep', 1)
  const [add] = loop(inner, 'provider', 1)
  assert.equal(name(collect.expression), 'sweeps')
  const keys = inner.expression
  assert.ok(ts.isCallExpression(keys) && !keys.questionDotToken && !keys.arguments.length)
  assert.equal(name(field(field(keys.expression, 'keys'), 'byProvider')), 'sweep')
  assert.ok(ts.isExpressionStatement(add))
  assert.equal(name(method(add.expression, 'providerNames', 'add', 1)[0]), 'provider')
  const sort = outer.expression
  assert.ok(ts.isCallExpression(sort) && !sort.questionDotToken && sort.arguments.length === 1)
  const array = field(sort.expression, 'sort')
  assert.ok(ts.isArrayLiteralExpression(array) && array.elements.length === 1 && ts.isSpreadElement(array.elements[0]))
  assert.equal(name(array.elements[0].expression), 'providerNames')
  const [fn] = sort.arguments
  assert.ok(ts.isArrowFunction(fn) && !fn.modifiers?.length && fn.parameters.length === 2)
  const [a, b] = fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken && !p.questionToken)
    return name(p.name)
  })
  assert.ok(a !== b && name(method(fn.body, a, 'localeCompare', 1)[0]) === b)
  return `
ghost function AttributionProviders(xs: seq<AttributionSweep>): set<string>
  decreases |xs|
{
  if |xs| == 0 then {} else AttributionProviders(xs[..|xs|-1]) + xs[|xs|-1].states.Keys
}
`
}

function lower(tree, rule) {
  const bindings = declarations(tree)
  for (const key of ['Set', 'Object', 'undefined']) assert.ok(!bindings.has(key))
  for (const [key, source] of [
    ['MODEL_ATTRIBUTION_EVENT_LIMIT', '@canonry/canonry-contracts'],
    ['classifyModelEvidence', './model-evidence.js'],
    ['modelEvidenceStatesEqual', './model-evidence.js'],
  ]) {
    assert.equal(bindings.get(key), 1)
    assert.ok(tree.statements.some(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === source &&
      s.importClause && !s.importClause.isTypeOnly && s.importClause.namedBindings?.elements?.some(i =>
        !i.propertyName && !i.isTypeOnly && name(i.name) === key)))
  }
  for (const key of ['logicalSweeps', rule.name]) assert.equal(bindings.get(key), 1)
  const fn = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === rule.name)
  assert.ok(!fn.asteriskToken && fn.modifiers?.length === 1 && fn.modifiers[0].kind === ts.SyntaxKind.ExportKeyword)
  const [param] = fn.parameters
  assert.ok(fn.parameters.length === 1 && !param.initializer && !param.dotDotDotToken && name(param.name) === 'input')
  assert.equal(fn.body.statements.length, 7)
  const [read, init, collect, choose, output, each, finish] = fn.body.statements
  const [arg] = call(local(read, 'sweeps'), 'logicalSweeps', 1)
  assert.equal(name(field(arg, 'observations')), 'input')
  const fallback = local(choose, 'classify')
  assert.ok(ts.isBinaryExpression(fallback) && fallback.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  assert.ok(name(field(fallback.left, 'classify')) === 'input' && name(fallback.right) === 'classifyModelEvidence')
  const result = local(output, 'attribution')
  assert.ok(ts.isAsExpression(result) && method(result.expression, 'Object', 'create', 1)[0].kind === ts.SyntaxKind.NullKeyword)
  assert.ok(ts.isReturnStatement(finish) && name(finish.expression) === 'attribution')
  const body = loop(each, 'provider', 7)
  return providers(init, collect, each) + scan(body) + publish(body.at(-1))
}

export function attributionProof() {
  assert.ok(Number.isSafeInteger(limit) && limit > 0)
  for (const { tree, rule } of proofSources(attributionRules)) {
    return lower(tree, rule) + readFileSync(new URL('./attribution.dfy', import.meta.url), 'utf8')
  }
  throw new Error('Missing buildModelAttribution')
}
