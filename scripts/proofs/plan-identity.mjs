// Resolve the two spot-check selectors against the same compiled v1 plan.
// Treat sortedUnique, the normalizer and the scope parser as primitives.
// String equality is observed after normalization only for query text.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { measurementUsageEdgeSchema } from '../../packages/contracts/src/measurement-plan.ts'
import { proofSources } from './sources.mjs'
import { binary, call, declaration, declarations, imported, method, name } from './syntax.mjs'

const file = 'packages/contracts/src/measurement-plan.ts'
export const planIdentityLemmas = [
  'PlanTargetExpansion', 'PlanMultiplicity', 'PlanTargetSlice', 'PlanUnknownKeys', 'PlanQuerySlice',
]

function field(expr, owner) {
  assert.ok(ts.isPropertyAccessExpression(expr) && !expr.questionDotToken)
  assert.equal(name(expr.expression), owner)
  return name(expr.name)
}

function oneArg(expr, member) {
  assert.ok(ts.isCallExpression(expr) && !expr.questionDotToken && expr.arguments.length === 1)
  const fn = expr.expression
  assert.ok(ts.isPropertyAccessExpression(fn) && !fn.questionDotToken && name(fn.name) === member)
  return [fn.expression, expr.arguments[0]]
}

function construct(expr, id) {
  assert.ok(ts.isNewExpression(expr) && name(expr.expression) === id && expr.arguments.length === 1)
  return expr.arguments[0]
}

function list(expr, size) {
  assert.ok(ts.isArrayLiteralExpression(expr) && expr.elements.length === size)
  return expr.elements
}

function loop(stmt) {
  assert.ok(ts.isForOfStatement(stmt) && !stmt.awaitModifier)
  const init = stmt.initializer
  assert.ok(ts.isVariableDeclarationList(init) && (init.flags & ts.NodeFlags.Const) && init.declarations.length === 1)
  const [item] = init.declarations
  assert.ok(!item.initializer)
  const body = ts.isBlock(stmt.statement) ? [...stmt.statement.statements] : [stmt.statement]
  return [name(item.name), stmt.expression, ...body]
}

function mapped(values, id) {
  assert.ok(values.has(id), id)
  return values.get(id)
}

// The throw may have a message builder in front of it. Only formatting
// operations may run in this block before the error is constructed.
function diagnostics(statements, message, inputs) {
  let parts
  function check(node) {
    if (ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) return
    if (ts.isTemplateExpression(node)) {
      for (const span of node.templateSpans) check(span.expression)
    } else if (ts.isBinaryExpression(node)) {
      assert.equal(node.operatorToken.kind, ts.SyntaxKind.PlusToken)
      check(node.left)
      check(node.right)
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      assert.ok(inputs.has(name(call(node, 'quotedList', 1)[0])))
    } else {
      assert.ok(parts)
      assert.ok(ts.isStringLiteral(method(node, parts, 'join', 1)[0]))
    }
  }
  if (statements.length) {
    const [id, initial] = declaration(statements[0])
    parts = id
    assert.ok(!inputs.has(parts))
    list(initial, 0)
    for (const stmt of statements.slice(1)) {
      assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isExpressionStatement(stmt.thenStatement))
      const test = stmt.expression
      assert.ok(ts.isPropertyAccessExpression(test) && inputs.has(name(test.expression)) && name(test.name) === 'length')
      check(method(stmt.thenStatement.expression, parts, 'push', 1)[0])
    }
  }
  check(message)
}

// Recognize only direct, unshadowed collection reads. Extra statements or
// bindings in a callback could mutate the plan or its indexes during a scan.
function extract(tree) {
  const sites = []
  const terms = new Map()
  const bound = declarations(tree)
  const normalize = 'normalizeMeasurementExecutionQueryText'
  const canonical = 'canonicalStrings'
  const error = 'MeasurementRunScopeError'
  const schema = 'measurementRunScopeSchema'
  imported(tree, './measurement-run.js', schema)
  imported(tree, './text-order.js', 'compareText')
  for (const id of ['Set', 'Map', 'Boolean']) assert.ok(!bound.has(id))
  for (const id of [canonical, normalize, error, 'quotedList']) assert.equal(bound.get(id), 1, id)
  assert.ok(tree.statements.some(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === './text-order.js' &&
    !s.importClause.isTypeOnly && s.importClause.namedBindings?.elements?.some(p =>
      !p.isTypeOnly && p.name.text === canonical && p.propertyName?.text === 'sortedUnique')))
  assert.deepEqual(measurementUsageEdgeSchema.options.map(t => t.shape.kind.value).sort(), ['baseline', 'target'])

  function params(fn, count) {
    assert.equal(fn.parameters.length, count)
    return fn.parameters.map(p => {
      assert.ok(!p.dotDotDotToken && !p.initializer && !p.questionToken)
      return name(p.name)
    })
  }

  function resolver(id, size) {
    assert.equal(bound.get(id), 1)
    const fn = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === id)
    assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
    assert.equal(fn.body.statements.length, size)
    sites.push({ file, start: fn.getStart() })
    return [...params(fn, 2), ...fn.body.statements]
  }

  function callback(expr, op) {
    const [input, fn] = oneArg(expr, op)
    assert.ok(ts.isArrowFunction(fn) && !fn.modifiers?.length)
    sites.push({ file, start: fn.getStart() })
    const [row] = params(fn, 1)
    const body = ts.isParenthesizedExpression(fn.body) ? fn.body.expression : fn.body
    return [input, row, body]
  }

  function missing(stmt, inputs, lookups, term) {
    const [id, init] = declaration(stmt)
    const [source, row, body] = callback(init, 'filter')
    const negated = ts.isPrefixUnaryExpression(body)
    if (negated) assert.equal(body.operator, ts.SyntaxKind.ExclamationToken)
    const [set, value] = oneArg(negated ? body.operand : body, 'has')
    assert.equal(name(source), inputs)
    assert.equal(name(value), row)
    assert.notEqual(name(set), row)
    terms.set(term, (negated ? 'k !in ' : 'k in ') + mapped(lookups, name(set)))
    return id
  }

  function reject(stmt, fields, lengths, term) {
    assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isBlock(stmt.thenStatement))
    const last = stmt.thenStatement.statements.at(-1)
    assert.ok(ts.isThrowStatement(last))
    const details = construct(last.expression, error)
    assert.ok(ts.isObjectLiteralExpression(details))
    const props = details.properties
    assert.equal(props.length, fields.size + 1)
    assert.ok(ts.isPropertyAssignment(props[0]) && name(props[0].name) === 'message')
    diagnostics(stmt.thenStatement.statements.slice(0, -1), props[0].initializer, new Set(fields.values()))
    for (const p of props.slice(1)) {
      const id = name(p.name)
      assert.equal(ts.isShorthandPropertyAssignment(p) ? id : name(p.initializer), mapped(fields, id))
      fields.delete(id)
    }
    function condition(expr) {
      if (ts.isBinaryExpression(expr)) {
        const op = expr.operatorToken.getText()
        if (['===', '!=='].includes(op)) {
          assert.ok(ts.isNumericLiteral(expr.right) && expr.right.text === '0')
          return '(' + condition(expr.left) + ') == ' + (op === '!==' ? 'true' : 'false')
        }
        return binary(expr, condition)
      }
      assert.ok(ts.isPropertyAccessExpression(expr) && !expr.questionDotToken && name(expr.name) === 'length')
      return '(|' + mapped(lengths, name(expr.expression)) + '| > 0)'
    }
    terms.set(term, condition(stmt.expression))
  }

  function result(stmt, nodes, groups, targets, queries, expanded) {
    assert.ok(ts.isReturnStatement(stmt) && ts.isObjectLiteralExpression(stmt.expression))
    const [scope, output] = stmt.expression.properties
    assert.equal(stmt.expression.properties.length, 2)
    assert.ok(ts.isPropertyAssignment(scope) && name(scope.name) === 'scope')
    assert.equal(name(output.name), 'executionNodes')
    assert.equal(ts.isShorthandPropertyAssignment(output) ? name(output.name) : name(output.initializer), nodes)
    const [data] = method(scope.initializer, schema, 'parse', 1)
    const expected = new Map(Object.entries({ groups, targets, queries, resolvedTargets: expanded }))
    assert.ok(ts.isObjectLiteralExpression(data) && data.properties.length === expected.size)
    for (const p of data.properties) {
      const key = name(p.name)
      const id = mapped(expected, key)
      if (id === undefined) list(p.initializer, 0)
      else assert.equal(ts.isShorthandPropertyAssignment(p) ? key : name(p.initializer), id)
      expected.delete(key)
    }
  }

  function targetSlice() {
    const [plan, scope, g, t, gi, ti, ug, ut, invalid, seed, expand, sort, used, nodes, empty, out] =
      resolver('resolveMeasurementRunScope', 14)
    function requested(stmt, key) {
      const [id, init] = declaration(stmt)
      const [values] = call(init, canonical, 1)
      assert.ok(ts.isBinaryExpression(values) && values.operatorToken.getText() === '??')
      assert.equal(field(values.left, scope), key)
      list(values.right, 0)
      return id
    }
    const groups = requested(g, 'groups')
    const direct = requested(t, 'targets')
    const [byKey, groupIndex] = declaration(gi)
    const [targets, targetIndex] = declaration(ti)
    const [gs, group, tuple] = callback(construct(groupIndex, 'Map'), 'map')
    const [key, entry] = list(tuple, 2)
    const [tsrc, target, value] = callback(construct(targetIndex, 'Set'), 'map')
    assert.deepEqual([field(gs, plan), field(tsrc, plan)], ['groups', 'targets'])
    assert.deepEqual([field(key, group), name(entry), field(value, target)], ['stableKey', group, 'stableKey'])
    const indexes = new Map([[byKey, 'knownGroups'], [targets, 'knownTargets']])
    const badG = missing(ug, groups, indexes, 'GROUP_MISSING')
    const badT = missing(ut, direct, indexes, 'TARGET_MISSING')
    reject(invalid, new Map([['unknownGroups', badG], ['unknownTargets', badT]]),
      new Map([[badG, 'badGroups'], [badT, 'badTargets']]), 'UNKNOWN')

    const [selected, initial] = declaration(seed)
    const source = name(construct(initial, 'Set'))
    assert.equal(source, direct)
    terms.set('SEED', 'direct')
    const [outer, names, inner, ...extra] = loop(expand)
    const [member, members, add, ...more] = loop(inner)
    assert.equal(extra.length + more.length, 0)
    assert.equal(name(names), groups)
    assert.ok(ts.isPropertyAccessExpression(members) && !members.questionDotToken && name(members.name) === 'targetKeys')
    assert.ok(ts.isNonNullExpression(members.expression))
    assert.equal(name(method(members.expression.expression, byKey, 'get', 1)[0]), outer)
    assert.ok(ts.isExpressionStatement(add) && new Set([outer, member, selected, byKey]).size === 4)
    const [inserted] = method(add.expression, selected, 'add', 1)
    terms.set('ADD', mapped(new Map([[outer, 'key'], [member, 't']]), name(inserted)))
    const [resolved, sorted] = declaration(sort)
    const [spread, comparator] = oneArg(sorted, 'sort')
    const [copy] = list(spread, 1)
    assert.ok(ts.isSpreadElement(copy) && name(copy.expression) === selected && name(comparator) === 'compareText')

    const [keys, lookup] = declaration(used)
    const [filter, read, projection] = callback(construct(lookup, 'Set'), 'map')
    const [edges, edge, predicate] = callback(filter, 'filter')
    assert.equal(field(edges, plan), 'usageEdges')
    assert.notEqual(edge, selected)
    const fields = new Map([['executionNodeKey', 'edge.execution'], ['queryId', 'edge.query'], ['targetKey', 'edge.target']])
    function expression(expr) {
      if (ts.isParenthesizedExpression(expr)) return expression(expr.expression)
      if (ts.isBinaryExpression(expr)) return binary(expr, expression)
      if (ts.isStringLiteral(expr)) return mapped(new Map([['baseline', 'true'], ['target', 'false']]), expr.text)
      if (ts.isPropertyAccessExpression(expr)) {
        assert.equal(field(expr, edge), 'kind')
        return 'edge.baseline'
      }
      const [arg] = method(expr, selected, 'has', 1)
      return '(' + mapped(fields, field(arg, edge)) + ' in selected)'
    }
    terms.set('ACCEPT', expression(predicate))
    terms.set('PROJECT', mapped(fields, field(projection, read)))
    const [output, slice] = declaration(nodes)
    const [sourceNodes, row, keep] = callback(slice, 'filter')
    assert.equal(field(sourceNodes, plan), 'executionNodes')
    assert.notEqual(row, keys)
    terms.set('NODE', nodeValue(method(keep, keys, 'has', 1)[0], row) + ' in keys')
    reject(empty, new Map([['emptyTargets', resolved]]), new Map([[output, 'result']]), 'EMPTY')
    result(out, output, groups, direct, undefined, resolved)
  }

  function nodeValue(expr, row) {
    if (ts.isCallExpression(expr)) {
      assert.equal(field(call(expr, normalize, 1)[0], row), 'queryText')
      return 'node.text'
    }
    assert.equal(field(expr, row), 'stableKey')
    return 'node.key'
  }

  function querySlice() {
    const [plan, queries, texts, init, scan, missingTexts, invalid, nodes, out] =
      resolver('resolveMeasurementRunQueryScope', 7)
    const [requested, values] = declaration(texts)
    const [mapping, predicate] = oneArg(call(values, canonical, 1)[0], 'filter')
    assert.equal(name(predicate), 'Boolean')
    assert.equal(name(method(mapping, queries, 'map', 1)[0]), normalize)
    const [index, map] = declaration(init)
    assert.ok(ts.isNewExpression(map) && name(map.expression) === 'Map' && map.arguments.length === 0)
    const [node, source, key, put, ...extra] = loop(scan)
    assert.equal(extra.length, 0)
    assert.equal(field(source, plan), 'executionNodes')
    const [local, normalized] = declaration(key)
    assert.equal(new Set([local, node, index]).size, 3)
    terms.set('INDEX', nodeValue(normalized, node))
    assert.ok(ts.isExpressionStatement(put))
    const [id, items] = method(put.expression, index, 'set', 2)
    assert.equal(name(id), local)
    const [prev, current] = list(items, 2)
    assert.ok(ts.isSpreadElement(prev) && ts.isParenthesizedExpression(prev.expression))
    const prior = prev.expression.expression
    assert.ok(ts.isBinaryExpression(prior) && prior.operatorToken.getText() === '??')
    assert.equal(name(method(prior.left, index, 'get', 1)[0]), local)
    list(prior.right, 0)
    assert.equal(name(current), node)
    const bad = missing(missingTexts, requested, new Map([[index, 'known']]), 'QUERY_MISSING')
    reject(invalid, new Map([['unknownQueries', bad]]), new Map([[bad, 'bad']]), 'UNKNOWN_QUERY')

    const [output, slice] = declaration(nodes)
    const [input, row, keep] = callback(slice, 'filter')
    assert.equal(field(input, plan), 'executionNodes')
    assert.notEqual(row, requested)
    const [arg] = method(keep, requested, 'includes', 1)
    terms.set('TEXT', nodeValue(arg, row) + ' in keys')
    result(out, output, undefined, undefined, requested, undefined)
  }

  targetSlice()
  querySlice()
  const proof = readFileSync(new URL('./plan-identity.dfy', import.meta.url), 'utf8')
    .replace(/@(\w+)@/g, (_, term) => mapped(terms, term))
  return { proof, sites }
}

function model() {
  for (const { tree } of proofSources([{ file }])) return extract(tree)
}
export const planIdentityProof = () => model().proof
export const planIdentitySites = () => model().sites
