// modelKeyClaims already proves tuple identity at each lookup and write.
// Lower the two folds side by side over the same arbitrary, normalized rows.
// The history projection consumes a query once, the score counts every row.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { CitationStates, percentOf } from '../../packages/contracts/src/index.ts'
import { percentOf as wirePercent } from '../../packages/contracts/src/ratio-unit.ts'
import { proofSources } from './sources.mjs'
import { binary, call, declaration, method, name } from './syntax.mjs'

const scores = 'packages/intelligence/src/provider-scores.ts'
const trends = 'packages/intelligence/src/provider-trends.ts'
export const providerTotalsRules = [
  { file: scores, name: 'buildProviderScores' },
  { file: trends, name: 'buildProviderTrends' },
  { file: trends, name: 'collectProviderKeys' },
]
export const providerTotalsLemmas = ['ProviderBuckets', 'ProviderEvidence', 'ProviderRates', 'ProviderOrdering', 'ProviderSparkline']

function field(node, property) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken && name(node.name) === property)
  return node.expression
}

function invoke(node, property, size) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === size)
  return [field(node.expression, property), ...node.arguments]
}

function expression(stmt) {
  assert.ok(ts.isExpressionStatement(stmt))
  return stmt.expression
}

function singleSpread(node) {
  assert.ok(ts.isArrayLiteralExpression(node) && node.elements.length === 1 && ts.isSpreadElement(node.elements[0]))
  return node.elements[0].expression
}

function fallback(node) {
  assert.ok(ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  return [node.left, node.right]
}

function local(node, key) {
  const [variable, value] = declaration(node)
  assert.equal(variable, key)
  return value
}

function empty(node, kind = 'Map') {
  if (kind === 'Array') assert.ok(ts.isArrayLiteralExpression(node) && node.elements.length === 0)
  else assert.ok(ts.isNewExpression(node) && name(node.expression) === kind && node.arguments?.length === 0)
}

function loop(node, input, item, count) {
  assert.ok(ts.isForOfStatement(node) && !node.awaitModifier && name(node.expression) === input)
  const list = node.initializer
  assert.ok(ts.isVariableDeclarationList(list) && list.flags & ts.NodeFlags.Const && list.declarations.length === 1)
  assert.equal(name(list.declarations[0].name), item)
  const steps = ts.isBlock(node.statement) ? node.statement.statements : [node.statement]
  assert.equal(steps.length, count)
  return [...steps]
}

function params(fn) {
  assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
  return fn.parameters.map(p => {
    assert.ok(!p.dotDotDotToken && !p.questionToken)
    if (p.initializer || p.name.text === 'limit') assert.ok(name(p.name) === 'limit' && p.initializer && ts.isNumericLiteral(p.initializer) && p.initializer.text === '12')
    return p.name
  })
}

function properties(node, keys) {
  assert.ok(ts.isObjectLiteralExpression(node))
  const values = new Map(node.properties.map(p => {
    assert.ok(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer))
    return [name(p.name), p.initializer ?? p.name]
  }))
  assert.equal(values.size, node.properties.length)
  assert.deepEqual(new Set(values.keys()), new Set(keys))
  return keys.map(key => values.get(key))
}

function body(tree, fn, inputs, count) {
  const found = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name.text === fn)
  assert.equal(found.length, 1)
  assert.deepEqual(params(found[0]).map(name), inputs)
  const steps = [...found[0].body.statements]
  assert.equal(steps.length, count)
  assert.ok(ts.isReturnStatement(steps.at(-1)))
  return steps
}

// Abstract a locale comparison by its sign, with distinct signs for each
// comparison column. A null model orders as the empty string only in sort.
function ordering(fn) {
  assert.ok(ts.isArrowFunction(fn))
  const [a, b] = params(fn).map(name)
  assert.ok(a && b && a !== b && fn.parameters.length === 2)
  function column(node) {
    if (ts.isParenthesizedExpression(node)) return column(node.expression)
    if (ts.isBinaryExpression(node)) {
      const [value, absent] = fallback(node)
      assert.ok(ts.isStringLiteral(absent) && absent.text === '')
      return [name(field(value, 'model')), 'modelOrder']
    }
    assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
    const key = name(node.name)
    assert.ok(['provider', 'createdAt'].includes(key))
    return [name(node.expression), key + 'Order']
  }
  function compare(node) {
    if (ts.isBinaryExpression(node)) {
      assert.equal(node.operatorToken.kind, ts.SyntaxKind.BarBarToken)
      const first = compare(node.left)
      return '(if ' + first + ' == 0 then ' + compare(node.right) + ' else ' + first + ')'
    }
    const [left, right] = invoke(node, 'localeCompare', 1).map(column)
    assert.ok(left[1] === right[1] && left[0] !== right[0] && [a, b].includes(left[0]) && [a, b].includes(right[0]))
    return left[0] === a ? left[1] : '(-' + left[1] + ')'
  }
  return compare(fn.body)
}

function increment(stmt) {
  let condition
  if (ts.isIfStatement(stmt)) {
    assert.ok(!stmt.elseStatement)
    const guard = stmt.expression
    if (ts.isPrefixUnaryExpression(guard)) {
      assert.equal(guard.operator, ts.SyntaxKind.ExclamationToken)
      const [value] = call(guard.operand, 'isCitationStateMeasured', 1)
      assert.equal(name(field(value, 'citationState')), 'snap')
      condition = '!isCitationStateMeasured(row.state)'
    } else {
      assert.ok(ts.isBinaryExpression(guard) && guard.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
      assert.equal(name(field(guard.left, 'citationState')), 'snap')
      assert.equal(name(field(guard.right, 'cited')), 'CitationStates')
      condition = 'row.state == ' + JSON.stringify(CitationStates.cited)
    }
    stmt = stmt.thenStatement
  }
  const update = expression(stmt)
  assert.ok(ts.isPostfixUnaryExpression(update) && update.operator === ts.SyntaxKind.PlusPlusToken)
  const target = update.operand
  assert.ok(ts.isPropertyAccessExpression(target) && !target.questionDotToken && name(target.expression) === 'group')
  return [name(target.name), condition ? '(if ' + condition + ' then 1 else 0)' : '1']
}

function scoreFold(tree) {
  const [start, each, output] = body(tree, 'buildProviderScores', ['snapshots'], 3)
  empty(local(start, 'modelGroups'))
  const [provider, model, key, group, ...writes] = loop(each, 'snapshots', 'snap', 8)
  assert.equal(name(field(local(provider, 'provider'), 'provider')), 'snap')
  const [label, absent] = fallback(local(model, 'model'))
  assert.equal(name(field(label, 'model')), 'snap')
  assert.equal(absent.kind, ts.SyntaxKind.NullKeyword)
  assert.deepEqual(call(local(key, 'key'), 'providerKey', 2).map(name), ['provider', 'model'])
  const [get, initial] = fallback(local(group, 'group'))
  assert.equal(name(method(get, 'modelGroups', 'get', 1)[0]), 'key')
  const counters = ['total', 'cited', 'citationNotMeasured']
  const keys = ['provider', 'model', ...counters]
  const [engine, variant, ...zeros] = properties(initial, keys)
  assert.deepEqual([name(engine), name(variant)], ['provider', 'model'])
  assert.ok(zeros.every(node => ts.isNumericLiteral(node) && node.text === '0'))
  assert.deepEqual(method(expression(writes.pop()), 'modelGroups', 'set', 2).map(name), ['key', 'group'])
  const deltas = new Map(writes.map(increment))
  assert.deepEqual(new Set(deltas.keys()), new Set(counters))

  const [sorted, emit] = invoke(output.expression, 'map', 1)
  const [values, byPair] = invoke(sorted, 'sort', 1)
  method(singleSpread(values), 'modelGroups', 'values', 0)
  assert.ok(ts.isArrowFunction(emit) && emit.parameters.length === 1 && ts.isParenthesizedExpression(emit.body))
  const [binding] = params(emit)
  assert.ok(ts.isObjectBindingPattern(binding))
  assert.deepEqual(binding.elements.map(p => {
    assert.ok(!p.dotDotDotToken && !p.initializer && !p.propertyName)
    return name(p.name)
  }).sort(), [...keys].sort())
  const fields = properties(emit.body.expression, [...keys, 'score'])
  const [part, whole] = call(fields.pop(), 'percentOf', 2)
  assert.deepEqual(fields.map(name), keys)
  function count(node) {
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.getText()
      assert.ok(['-', '+'].includes(op))
      return '(' + count(node.left) + ' ' + op + ' ' + count(node.right) + ')'
    }
    assert.ok(counters.includes(name(node)))
    return 'n.' + name(node)
  }
  return `
function CountProvider(n: ProviderCounts, row: ProviderAnswer): ProviderCounts {
  ProviderCounts(${counters.map(k => 'n.' + k + ' + ' + deltas.get(k)).join(', ')})
}
ghost function ProviderScore(n: ProviderCounts): HistoryRate {
  HistoryPercent(${count(part)}, ${count(whole)})
}
function ProviderOrder(providerOrder: int, modelOrder: int): int { ${ordering(byPair)} }
`
}

function snapKey(node) {
  const [provider, model] = call(node, 'providerKey', 2)
  assert.equal(name(field(provider, 'provider')), 'snap')
  assert.equal(name(field(model, 'model')), 'snap')
}

function trendFold(tree) {
  const [init, collect, finish] = body(tree, 'collectProviderKeys', ['perRun'], 3)
  empty(local(init, 'keys'), 'Set')
  const [outer] = loop(collect, 'perRun', 'snaps', 1)
  const [inner] = loop(outer, 'snaps', 'snap', 1)
  snapKey(method(expression(inner), 'keys', 'add', 1)[0])
  assert.equal(name(finish.expression), 'keys')

  const [select, keys, result, setup, process, output] = body(tree, 'buildProviderTrends', ['runs', 'snapshotsByRunId', 'limit'], 6)
  const [slice, display] = invoke(local(select, 'recent'), 'sort', 1)
  const [ordered, start, end] = invoke(slice, 'slice', 2)
  assert.ok(ts.isNumericLiteral(start) && start.text === '0' && name(end) === 'limit')
  const [source, pick] = invoke(ordered, 'sort', 1)
  assert.equal(name(singleSpread(source)), 'runs')
  const [all] = call(local(keys, 'keys'), 'collectProviderKeys', 1)
  method(all, 'snapshotsByRunId', 'values', 0)
  empty(local(result, 'result'))
  const [seed] = loop(setup, 'keys', 'key', 1)
  const [seedKey, seedSeries] = method(expression(seed), 'result', 'set', 2)
  assert.equal(name(seedKey), 'key')
  empty(seedSeries, 'Array')
  assert.equal(name(output.expression), 'result')

  const [load, initMap, each, series] = loop(process, 'recent', 'run', 4)
  const [get, absent] = fallback(local(load, 'snaps'))
  assert.equal(name(field(method(get, 'snapshotsByRunId', 'get', 1)[0], 'id')), 'run')
  empty(absent, 'Array')
  empty(local(initMap, 'perKey'))
  const [key, queries, insert, observe] = loop(each, 'snaps', 'snap', 4)
  snapKey(local(key, 'key'))
  const [lookup, blank] = fallback(local(queries, 'queryMap'))
  assert.equal(name(method(lookup, 'perKey', 'get', 1)[0]), 'key')
  empty(blank)
  assert.deepEqual(method(expression(insert), 'perKey', 'set', 2).map(name), ['key', 'queryMap'])
  const [target, query, state] = call(expression(observe), 'recordCitation', 3)
  assert.equal(name(target), 'queryMap')
  assert.equal(name(field(query, 'queryId')), 'snap')
  assert.equal(name(field(state, 'citationState')), 'snap')

  const [current, initial, branch, append] = loop(series, 'keys', 'key', 4)
  assert.equal(name(method(local(current, 'queryMap'), 'perKey', 'get', 1)[0]), 'key')
  assert.ok(ts.isVariableStatement(initial) && initial.declarationList.flags & ts.NodeFlags.Let)
  const [rate] = initial.declarationList.declarations
  assert.ok(initial.declarationList.declarations.length === 1 && name(rate.name) === 'rate')
  assert.ok(ts.isIfStatement(branch) && ts.isIfStatement(branch.elseStatement) && !branch.elseStatement.elseStatement)
  function operand(node) {
    if (ts.isIdentifier(node) && name(node) === 'queryMap') return 'present'
    if (ts.isNumericLiteral(node) && node.text === '0') return '0'
    if (ts.isBinaryExpression(node)) return binary(node, operand)
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'size') {
      assert.equal(name(field(node, 'size')), 'queryMap')
      return '|queries|'
    }
    const [array, predicate] = invoke(field(node, 'length'), 'filter', 1)
    assert.equal(name(predicate), 'Boolean')
    method(singleSpread(array), 'queryMap', 'values', 0)
    return '|TrueIds(queries)|'
  }
  function value(node) {
    if (node.kind === ts.SyntaxKind.NullKeyword) return 'NoPercent'
    if (ts.isNumericLiteral(node) && node.text === '0') return 'ZeroPercent'
    return 'HistoryPercent(' + call(node, 'percentOf', 2).map(operand).join(', ') + ')'
  }
  function arm(node) {
    const block = node.thenStatement
    assert.ok(ts.isBlock(block) && block.statements.length === 1)
    const assign = expression(block.statements[0])
    assert.ok(ts.isBinaryExpression(assign) && assign.operatorToken.kind === ts.SyntaxKind.EqualsToken && name(assign.left) === 'rate')
    return 'if ' + operand(node.expression) + ' then ' + value(assign.right) + ' else '
  }
  const [points, point] = invoke(expression(append), 'push', 1)
  assert.ok(ts.isNonNullExpression(points))
  assert.equal(name(method(points.expression, 'result', 'get', 1)[0]), 'key')
  const [metric, stamp] = properties(point, ['rate', 'createdAt'])
  assert.equal(name(metric), 'rate')
  assert.equal(name(field(stamp, 'createdAt')), 'run')
  return `
ghost function ProviderPoint(present: bool, queries: map<string, bool>): HistoryRate {
  ${arm(branch)}${arm(branch.elseStatement)}${value(rate.initializer)}
}
function PickRun(createdAtOrder: int): int { ${ordering(pick)} }
function DisplayRun(createdAtOrder: int): int { ${ordering(display)} }

ghost function ProviderTrendLine(runs: seq<HistoryRun>, rows: map<string, seq<ProviderAnswer>>,
                                  key: ProviderPair): seq<(string, HistoryRate)>
  decreases |runs|
{
  if |runs| == 0 then [] else
  var run := runs[|runs|-1];
  var groups := ProviderFold(if run.id in rows then rows[run.id] else []);
  var value := ProviderPoint(key in groups, ProviderAt(groups, key).queries);
  ProviderTrendLine(runs[..|runs|-1], rows, key) + [(run.createdAt, value)]
}
`
}

export function providerTotalsProof() {
  assert.equal(percentOf, wirePercent)
  const contracts = '@canonry/canonry-contracts'
  let code = '\n'
  for (const { tree, rule } of proofSources(providerTotalsRules.slice(0, 2))) {
    const score = rule.file === scores
    const expected = new Map(score
      ? [['percentOf', contracts], ['CitationStates', contracts], ['isCitationStateMeasured', contracts], ['providerKey', './provider-trends.js']]
      : [['percentOf', contracts], ['recordCitation', './query-coverage.js']])
    for (const s of tree.statements) {
      if (ts.isImportDeclaration(s)) {
        const clause = s.importClause
        assert.ok(!clause.isTypeOnly && !clause.name && ts.isNamedImports(clause.namedBindings))
        for (const item of clause.namedBindings.elements) {
          if (item.isTypeOnly) continue
          assert.ok(!item.propertyName && expected.get(name(item.name)) === s.moduleSpecifier.text)
          expected.delete(name(item.name))
        }
      } else if (ts.isFunctionDeclaration(s)) {
        assert.ok(!['Map', 'Set', 'Boolean'].includes(name(s.name)))
      } else assert.ok(ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s))
    }
    assert.equal(expected.size, 0)
    code += score ? scoreFold(tree) : trendFold(tree)
  }
  return code + readFileSync(new URL('./provider-totals.dfy', import.meta.url), 'utf8')
}
