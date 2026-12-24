// Translate both complete iterations, then the history guards, array reads
// and result. Only the projected row signals are needed. pairContribution
// is the same function proved by the typed rules. All counts are bounded
// by the JS array length, which fits exactly in a Number.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'

const file = 'packages/intelligence/src/health.ts'
export const healthRules = ['computeHealth', 'computeHealthTrend'].map(name => ({ file, name }))
const counters = ['total', 'cited', 'citationNotMeasured', 'excludedNoRetrieval', 'mentioned']
const overallFields = ['overallCitedRate', 'overallMentionRate', ...counters.map(k => k + 'Pairs'), 'providerBreakdown']

function id(node) {
  assert.ok(ts.isIdentifier(node))
  return node.text
}

function ref(node) {
  if (ts.isIdentifier(node)) return id(node)
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  return id(node.expression) + '.' + id(node.name)
}

function call(node, fn, count) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === count)
  assert.equal(ref(node.expression), fn)
  return [...node.arguments]
}

function read(locals, key) {
  assert.ok(locals.has(key), key)
  return locals.get(key)
}

function declaration(stmt, kind = ts.NodeFlags.Const) {
  assert.ok(ts.isVariableStatement(stmt))
  const list = stmt.declarationList
  assert.ok((list.flags & kind) && list.declarations.length === 1)
  const [binding] = list.declarations
  return [id(binding.name), binding.initializer]
}

function loop(stmt, source, size) {
  assert.ok(ts.isForOfStatement(stmt) && !stmt.awaitModifier && ts.isBlock(stmt.statement))
  assert.equal(ref(stmt.expression), source)
  const list = stmt.initializer
  assert.ok(ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) && list.declarations.length === 1)
  const [binding] = list.declarations
  assert.ok(!binding.initializer)
  assert.equal(stmt.statement.statements.length, size)
  return [binding.name, ...stmt.statement.statements]
}

function record(node, fields) {
  assert.ok(ts.isObjectLiteralExpression(node))
  const values = new Map(node.properties.map(p => {
    assert.ok(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer))
    return [id(p.name), p.initializer ?? p.name]
  }))
  assert.equal(node.properties.length, fields.length)
  return fields.map(k => read(values, k))
}

function digit(node) {
  assert.ok(ts.isNumericLiteral(node) && /^\d$/.test(node.text))
  return node.text
}

// Keep rate-producing operations as constructors: a proof about rounded
// results alone could miss a wrong numerator or reversed subtraction.
function expression(node, locals, rate = false) {
  const value = (child, asRate) => expression(child, locals, asRate)
  if (ts.isParenthesizedExpression(node)) return value(node.expression, rate)
  if (node.kind === ts.SyntaxKind.NullKeyword) {
    assert.ok(rate)
    return 'MissingRate'
  }
  if (ts.isNumericLiteral(node)) {
    if (!rate) return digit(node)
    assert.equal(digit(node), '0')
    return 'ZeroRate'
  }
  if (ts.isConditionalExpression(node)) {
    return `(if ${value(node.condition)} then ${value(node.whenTrue, rate)} else ${value(node.whenFalse, rate)})`
  }
  if (ts.isCallExpression(node)) {
    assert.ok(rate)
    return 'HealthRateOver(' + call(node, 'rateOver', 2).map(n => value(n)).join(', ') + ')'
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.getText()
    if (rate) {
      assert.ok(op === '/' || op === '-')
      const operation = op === '/' ? 'DivideRate' : 'SubtractRates'
      return `${operation}(${value(node.left, op === '-')}, ${value(node.right, op === '-')})`
    }
    assert.ok(['>', '>=', '<', '<=', '===', '!==', '||', '&&', '-'].includes(op), op)
    // Structural equality of two fractions would not be number equality.
    // Permit comparisons of projected rates only against null.
    const nullTest = node.left.kind === ts.SyntaxKind.NullKeyword || node.right.kind === ts.SyntaxKind.NullKeyword
    if (nullTest) assert.ok(op === '===' || op === '!==')
    return `(${value(node.left, nullTest)} ${op.replace('===', '==').replace('!==', '!=')} ${value(node.right, nullTest)})`
  }
  const binding = read(locals, ref(node))
  if (!rate) assert.equal(typeof binding, 'string')
  return binding.rate ?? binding
}

function fields(owner, keys, target) {
  return new Map(keys.map(k => [owner + '.' + k, target + '.' + k]))
}

// Four independent accumulators. Each write can only add a contribution
// from the current input, so the statements can be evaluated in parallel.
function additions(writes, names, source, previous) {
  const deltas = new Map()
  for (const stmt of writes) {
    assert.ok(ts.isExpressionStatement(stmt))
    const step = stmt.expression
    if (ts.isPostfixUnaryExpression(step)) {
      assert.equal(step.operator, ts.SyntaxKind.PlusPlusToken)
      deltas.set(ref(step.operand), '1')
    } else {
      assert.ok(ts.isBinaryExpression(step) && step.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)
      deltas.set(ref(step.left), read(source, ref(step.right)))
    }
  }
  return 'HealthCounts(' + names.map((k, i) => previous + '.' + counters[i] + ' + ' + read(deltas, k)).join(', ') + ')'
}

function groups(stmt, input, map) {
  const [item, contribute, load, ...body] = loop(stmt, input + '.snapshots', 8)
  const row = id(item)
  const [pair, invoke] = declaration(contribute)
  const [stats, lookup] = declaration(load)
  assert.equal(new Set([row, pair, stats, map, input]).size, 5)
  const props = fields(row, ['cited', 'answerMentioned', 'searchSkipped'], 'row')
  const args = call(invoke, 'pairContribution', 3).map(arg => read(props, ref(arg)))
  assert.ok(ts.isBinaryExpression(lookup) && lookup.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  const [key] = call(lookup.left, map + '.get', 1)
  assert.equal(ref(key), row + '.provider')
  const initial = record(lookup.right, counters).map(digit)
  const write = body.pop()
  assert.ok(ts.isExpressionStatement(write))
  assert.deepEqual(call(write.expression, map + '.set', 2).map(ref), [ref(key), stats])
  const delta = fields(pair, counters.slice(1), 'pair')
  const next = additions(body, counters.map(k => stats + '.' + k), delta, 'base')
  return `
opaque ghost function HealthBuckets(xs: seq<HealthRow>): map<string, HealthCounts>
  decreases |xs|
{
  if |xs| == 0 then map[] else
  var prior := HealthBuckets(xs[..|xs|-1]);
  var row := xs[|xs|-1];
  var pair := pairContribution(${args.join(', ')});
  var base := if row.provider in prior then prior[row.provider] else HealthCounts(${initial.join(', ')});
  prior[row.provider := ${next}]
}
`
}

function view(node, locals, breakdown) {
  const keys = breakdown ? overallFields : ['citedRate', 'mentionRate', ...counters]
  const [cited, mentioned, ...counts] = record(node, keys)
  if (breakdown) {
    const copy = counts.pop()
    assert.ok(ts.isObjectLiteralExpression(copy) && copy.properties.length === 1)
    const [spread] = copy.properties
    assert.ok(ts.isSpreadAssignment(spread))
    assert.equal(id(spread.expression), breakdown)
  }
  const operands = counts.map(n => read(locals, ref(n))).join(', ')
  return `HealthView(HealthCounts(${operands}), ${expression(cited, locals, true)}, ${expression(mentioned, locals, true)})`
}

function health(input, statements) {
  assert.equal(statements.length, 10)
  const [map, init] = declaration(statements[0])
  assert.ok(ts.isNewExpression(init) && id(init.expression) === 'Map' && init.arguments?.length === 0)
  const [collect, output, reduce, result] = statements.slice(6)
  assert.ok(ts.isReturnStatement(result))
  const totals = new Map(statements.slice(1, 6).map(stmt => declaration(stmt, ts.NodeFlags.Let)))
  const names = record(result.expression, overallFields).slice(2, -1).map(id)
  const initial = names.map(key => digit(read(totals, key)))
  const [breakdown, empty] = declaration(output)
  assert.ok(ts.isAsExpression(empty))
  assert.equal(call(empty.expression, 'Object.create', 1)[0].kind, ts.SyntaxKind.NullKeyword)
  const [binding, ...writes] = loop(reduce, map, 6)
  assert.ok(ts.isArrayBindingPattern(binding) && binding.elements.length === 2)
  const [provider, stats] = binding.elements.map(e => {
    assert.ok(ts.isBindingElement(e) && !e.dotDotDotToken && !e.initializer && !e.propertyName)
    return id(e.name)
  })
  assert.equal(new Set([provider, stats, breakdown, map, ...names]).size, 9)
  const store = writes.pop()
  assert.ok(ts.isExpressionStatement(store) && ts.isBinaryExpression(store.expression))
  const { left, operatorToken, right } = store.expression
  assert.ok(operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isElementAccessExpression(left) && !left.questionDotToken)
  assert.equal(id(left.expression), breakdown)
  assert.equal(id(left.argumentExpression), provider)
  const statsFields = fields(stats, counters, 'stats')
  const next = additions(writes, names, statsFields, 'prior.totals')
  const totalFields = new Map(names.map((name, i) => [name, 'totals.' + counters[i]]))
  return groups(collect, input, map) + `
ghost function HealthProviderRecord(stats: HealthCounts): HealthView {
  ${view(right, statsFields)}
}

opaque ghost function HealthReduce(buckets: map<string, HealthCounts>, order: seq<string>): HealthFold
  decreases |order|
{
  if |order| == 0 then HealthFold(HealthCounts(${initial.join(', ')}), map[]) else
  var prior := HealthReduce(buckets, order[..|order|-1]);
  var provider := order[|order|-1];
  if provider !in buckets then prior else
  var stats := buckets[provider];
  HealthFold(${next}, prior.breakdown[provider := HealthProviderRecord(stats)])
}

ghost function HealthOverall(totals: HealthCounts): HealthView {
  ${view(result.expression, totalFields, breakdown)}
}
`
}

function trend(input, statements) {
  const locals = new Map([[input + '.length', '|rates|']])
  function returned(stmt) {
    assert.ok(ts.isReturnStatement(stmt))
    const values = record(stmt.expression, ['current', 'previous', 'delta'])
    return 'HealthMovement(' + values.map(n => expression(n, locals, true)).join(', ') + ')'
  }
  const steps = statements.slice(0, -1).map((stmt, i) => {
    if (ts.isIfStatement(stmt)) {
      assert.ok(!stmt.elseStatement && ts.isBlock(stmt.thenStatement) && stmt.thenStatement.statements.length === 1)
      return `if ${expression(stmt.expression, locals)} then ${returned(stmt.thenStatement.statements[0])} else`
    }
    const [key, node] = declaration(stmt)
    assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken && id(node.name) === 'overallCitedRate')
    const [arg] = call(node.expression, 'computeHealth', 1)
    const access = ts.isNonNullExpression(arg) ? arg.expression : arg
    assert.ok(ts.isElementAccessExpression(access) && !access.questionDotToken && id(access.expression) === input)
    const index = expression(access.argumentExpression, locals)
    assert.ok(!locals.has(key) && key !== input)
    locals.set(key, { rate: 'v' + i })
    return `var v${i} := rates[${index}];`
  })
  return `
ghost function HealthTrendValue(rates: seq<HealthRate>): HealthMovement {
  ${steps.join('\n  ')}
  ${returned(statements.at(-1))}
}
`
}

function extract(tree) {
  const helpers = new Set(['Map', 'Object', 'computeHealth', 'pairContribution', 'rateOver'])
  function visit(node) {
    if (node.name && ts.isIdentifier(node.name) && helpers.has(node.name.text)) {
      assert.ok(ts.isFunctionDeclaration(node) && node.parent === tree && !['Map', 'Object'].includes(node.name.text),
        'Shadowed binding ' + node.name.text)
    }
    node.forEachChild(visit)
  }
  visit(tree)
  function body(name, count, exported) {
    const matches = tree.statements.filter(n => ts.isFunctionDeclaration(n) && n.name?.text === name)
    assert.equal(matches.length, 1)
    const [fn] = matches
    assert.ok(ts.isBlock(fn.body) && !fn.asteriskToken && fn.parameters.length === count)
    assert.deepEqual(fn.modifiers?.map(m => m.kind) ?? [], exported ? [ts.SyntaxKind.ExportKeyword] : [])
    const params = fn.parameters.map(p => {
      assert.ok(!p.initializer && !p.questionToken && !p.dotDotDotToken)
      return id(p.name)
    })
    return [...params, fn.body.statements]
  }
  const [part, total, stmts] = body('rateOver', 2, false)
  assert.ok(stmts.length === 1 && ts.isReturnStatement(stmts[0]))
  const locals = new Map([[part, 'part'], [total, 'total']])
  return `
ghost function HealthRateOver(part: int, total: int): HealthRate {
  ${expression(stmts[0].expression, locals, true)}
}
` + health(...body('computeHealth', 1, true)) + trend(...body('computeHealthTrend', 1, true))
}

export function healthProof() {
  for (const { tree } of proofSources([{ file }])) {
    return extract(tree) + readFileSync(new URL('./health.dfy', import.meta.url), 'utf8')
  }
  throw new Error('Missing health source')
}
