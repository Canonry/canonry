import { parseSignature } from './translate.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { QueryClasses } from '../../packages/contracts/src/query-class.ts'
import { CitationStates } from '../../packages/contracts/src/run.ts'
import { MIN_TREND_POINTS } from '../../packages/contracts/src/trend-stability.ts'
import { proofSources } from './sources.mjs'

const contracts = 'packages/contracts/src/'

function selection(module, name, input, legacy) {
  return {
    file: contracts + module + '.ts', ...parseSignature(name + '(' + input + ')'), output: 'string[]',
    ensures: [
      `${input}.queries !== undefined ==> outcome === ${input}.queries`,
      `(${input}.queries === undefined && ${input}.${legacy} !== undefined) ==> outcome === ${input}.${legacy}`,
      `(${input}.queries === undefined && ${input}.${legacy} === undefined) ==> outcome.length === 0`,
    ],
  }
}

export const metricsRules = [
  selection('config-schema', 'resolveConfigSpecQueries', 'spec', 'keywords'),
  selection('snapshot', 'resolveSnapshotRequestQueries', 'input', 'phrases'),
  {
    file: contracts + 'trend-stability.ts',
    ...parseSignature('isTrendBaseline(points)'),
    strings: ['unknown'],
    ensures: ['!outcome === (points.length >= 4)'],
  },
]

// In the count readers every collection is consumed only as a set of IDs.
// Treat a batch as a set of rows after checking that each loop body consists
// only of independent Set.adds or grouping rows for that same reduction.
// Duplicates and order remain observable in the separate history Map fold.
function id(node) {
  assert.ok(ts.isIdentifier(node))
  return node.text
}

function field(node) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  return [id(node.expression), id(node.name)]
}

function args(node, fn, n) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === n)
  assert.deepEqual(Array.isArray(fn) ? field(node.expression) : id(node.expression), fn)
  return [...node.arguments]
}

function decl(node) {
  assert.ok(ts.isVariableStatement(node) && (node.declarationList.flags & ts.NodeFlags.Const))
  assert.equal(node.declarationList.declarations.length, 1)
  const [d] = node.declarationList.declarations
  return [id(d.name), d.initializer]
}

function empty(node, type) {
  const [name, value] = decl(node)
  assert.ok(ts.isNewExpression(value) && id(value.expression) === type && value.arguments?.length === 0)
  return name
}

function record(node, fields, expr) {
  assert.ok(ts.isReturnStatement(node) && ts.isObjectLiteralExpression(node.expression))
  const props = new Map(node.expression.properties.map(p => {
    assert.ok(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer))
    return [id(p.name), p.initializer ?? p.name]
  }))
  assert.equal(node.expression.properties.length, props.size)
  assert.deepEqual([...props.keys()].sort(), [...fields].sort())
  return fields.map(key => expr(props.get(key), key)).join(', ')
}

function inputs(fn, count) {
  assert.ok(fn.body && !fn.asteriskToken && !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
  assert.equal(fn.parameters.length, count)
  return fn.parameters.map(p => {
    assert.ok(!p.dotDotDotToken && !p.questionToken && !p.initializer)
    return id(p.name)
  })
}

function loop(node, source, length) {
  assert.ok(ts.isForOfStatement(node) && !node.awaitModifier && ts.isBlock(node.statement))
  assert.equal(id(node.expression), source)
  assert.ok(ts.isVariableDeclarationList(node.initializer) && (node.initializer.flags & ts.NodeFlags.Const))
  assert.equal(node.initializer.declarations.length, 1)
  const [item] = node.initializer.declarations
  assert.ok(!item.initializer)
  assert.equal(node.statement.statements.length, length)
  return [id(item.name), ...node.statement.statements]
}

function rowValue(node, row) {
  const [owner, key] = field(node)
  assert.ok(owner === row && ['queryId', 'citationState', 'answerMentioned'].includes(key))
  return 'row.' + key
}

function observation(node, row) {
  if (ts.isCallExpression(node)) {
    const [state] = args(node, 'isCitationStateMeasured', 1)
    return 'isCitationStateMeasured(' + rowValue(state, row) + ')'
  }
  assert.ok(ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
  const left = rowValue(node.left, row)
  if (node.right.kind === ts.SyntaxKind.TrueKeyword) return left + ' == Value(true)'
  const [owner, key] = field(node.right)
  assert.ok(owner === 'CitationStates' && Object.hasOwn(CitationStates, key))
  return left + ' == ' + JSON.stringify(CitationStates[key])
}

function addition(node, row, target) {
  assert.ok(ts.isExpressionStatement(node))
  const [key] = args(node.expression, [target, 'add'], 1)
  return rowValue(key, row)
}

function arithmetic(node, variable, size) {
  if (ts.isIdentifier(node)) return variable(node.text)
  if (ts.isNumericLiteral(node)) {
    assert.equal(node.text, '0')
    return '0'
  }
  if (ts.isPropertyAccessExpression(node)) {
    const [owner, key] = field(node)
    assert.equal(key, 'size')
    return '|' + size(owner) + '|'
  }
  assert.ok(ts.isBinaryExpression(node))
  const op = { '-': '-', '+': '+', '===': '==', '>': '>', '&&': '&&' }[node.operatorToken.getText()]
  assert.ok(op)
  return '(' + arithmetic(node.left, variable, size) + ' ' + op + ' ' + arithmetic(node.right, variable, size) + ')'
}

function read(bindings, name) {
  assert.ok(bindings.has(name), name)
  return bindings.get(name)
}

function countQueries(fn) {
  const [source] = inputs(fn, 1)
  const statements = fn.body.statements
  assert.equal(statements.length, 6)
  const sets = statements.slice(0, 4).map(s => empty(s, 'Set'))
  const [row, ...writes] = loop(statements[4], source, sets.length)
  const projected = new Map()
  for (const write of writes) {
    let call = write
    let condition = ''
    if (ts.isIfStatement(write)) {
      assert.ok(!write.elseStatement)
      condition = ' && ' + observation(write.expression, row)
      call = write.thenStatement
    }
    assert.ok(ts.isExpressionStatement(call) && ts.isCallExpression(call.expression))
    const [target] = field(call.expression.expression)
    assert.ok(sets.includes(target) && !projected.has(target))
    projected.set(target, '(set row | row in rows' + condition + ' :: ' + addition(call, row, target) + ')')
  }
  const fields = ['totalQueries', 'citedQueries', 'mentionedQueries', 'citationNotMeasuredQueries']
  const totals = record(statements[5], fields, node => arithmetic(node, assert.fail, key => read(projected, key)))
  return `
ghost function CountObserved(rows: set<GaugeRow>): SignalCounts {
  SignalCounts(${totals})
}
`
}

function queryClass(node) {
  let key
  if (ts.isElementAccessExpression(node)) {
    assert.ok(!node.questionDotToken && id(node.expression) === 'QueryClasses' && ts.isStringLiteral(node.argumentExpression))
    key = node.argumentExpression.text
  } else {
    const [owner, property] = field(node)
    assert.equal(owner, 'QueryClasses')
    key = property
  }
  assert.ok(Object.hasOwn(QueryClasses, key))
  return JSON.stringify(QueryClasses[key])
}

function classCounts(fn) {
  const [source, classifier] = inputs(fn, 2)
  assert.equal(fn.body.statements.length, 6)
  const [init, seen, missing, each, skip, output] = fn.body.statements
  const [buckets, initial] = decl(init)
  assert.ok(ts.isObjectLiteralExpression(initial))
  const keys = initial.properties.map(property => {
    assert.ok(ts.isPropertyAssignment(property) && ts.isComputedPropertyName(property.name))
    assert.ok(ts.isArrayLiteralExpression(property.initializer) && property.initializer.elements.length === 0)
    return queryClass(property.name.expression)
  })
  assert.deepEqual(keys.sort(), ['"branded"', '"non-brand"'])
  const observed = empty(seen, 'Set')
  const unknown = empty(missing, 'Set')
  const [row, add, classify, branch] = loop(each, source, 3)
  const [kind, call] = decl(classify)
  const [argument] = args(call, classifier, 1)
  const key = rowValue(argument, row)
  assert.ok(ts.isIfStatement(branch) && ts.isBinaryExpression(branch.expression))
  const test = branch.expression
  assert.ok(id(test.left) === kind && test.right.kind === ts.SyntaxKind.NullKeyword)
  assert.equal(test.operatorToken.kind, ts.SyntaxKind.EqualsEqualsEqualsToken)
  const unmatched = addition(branch.thenStatement, row, unknown)
  const otherwise = branch.elseStatement
  assert.ok(ts.isExpressionStatement(otherwise) && ts.isCallExpression(otherwise.expression))
  const push = otherwise.expression
  assert.ok(!push.questionDotToken && push.arguments.length === 1 && id(push.arguments[0]) === row)
  assert.ok(ts.isPropertyAccessExpression(push.expression) && !push.expression.questionDotToken && id(push.expression.name) === 'push')
  const slot = push.expression.expression
  assert.ok(ts.isElementAccessExpression(slot) && !slot.questionDotToken && id(slot.expression) === buckets && id(slot.argumentExpression) === kind)
  const sets = new Map([[observed, 'seen'], [unknown, 'unknown']])
  const value = node => arithmetic(node, assert.fail, k => read(sets, k))
  assert.ok(ts.isIfStatement(skip) && !skip.elseStatement && ts.isReturnStatement(skip.thenStatement))
  assert.equal(skip.thenStatement.expression.kind, ts.SyntaxKind.NullKeyword)
  const results = record(output, ['nonBrand', 'branded', 'unclassifiedQueries'], (node, property) => {
    if (property === 'unclassifiedQueries') return value(node)
    const [bucket] = args(node, 'summarizeObservedQueryCounts', 1)
    assert.ok(ts.isElementAccessExpression(bucket) && !bucket.questionDotToken && id(bucket.expression) === buckets)
    const label = queryClass(bucket.argumentExpression)
    return 'CountObserved(set row | row in rows && ' + key + ' in classes && classes[' + key + '] == ' + label + ')'
  })
  return `
ghost function CountClasses(rows: set<GaugeRow>, classes: map<string, MetricClass>): Option<ClassSummary> {
  var seen := set row | row in rows :: ${addition(add, row, observed)};
  var unknown := set row | row in rows && ${key} !in classes :: ${unmatched};
  if ${value(skip.expression)} then None else Some(ClassSummary(${results}))
}
`
}

// Preserve the actual map writes and rate operands for a selected run. The
// shared aggregation proof supplies RecordCoverage and the recordCitation
// projection, including their behavior for unmeasured answers.
function history(fn) {
  const [runs, lookup, limit] = fn.parameters
  assert.equal(fn.parameters.length, 3)
  assert.ok(!runs.initializer && !lookup.initializer && !lookup.dotDotDotToken && limit.initializer)
  assert.equal(fn.body.statements.length, 2)
  const [selection, result] = fn.body.statements
  const [recent] = decl(selection)
  assert.ok(ts.isReturnStatement(result))
  const [point] = args(result.expression, [recent, 'map'], 1)
  assert.ok(ts.isArrowFunction(point) && ts.isBlock(point.body))
  const [run] = inputs(point, 1)
  assert.equal(point.body.statements.length, 11)
  const [fetch, first, second, each, ...tail] = point.body.statements
  const [input, load] = decl(fetch)
  assert.ok(ts.isBinaryExpression(load) && load.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  assert.ok(ts.isArrayLiteralExpression(load.right) && !load.right.elements.length)
  const [match] = args(load.left, [id(lookup.name), 'get'], 1)
  assert.deepEqual(field(match), [run, 'id'])
  const maps = new Map([[empty(first, 'Map'), 'cites'], [empty(second, 'Map'), 'names']])
  const [row, ...steps] = loop(each, input, 2)
  const updates = new Map()
  for (const statement of steps) {
    assert.ok(ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression))
    const call = statement.expression
    const helper = id(call.expression)
    const [owner, key, value] = args(call, helper, 3)
    const slot = read(maps, id(owner))
    assert.ok(!updates.has(slot))
    let evidence
    if (helper === 'recordCitation') {
      assert.deepEqual(field(value), [row, 'citationState'])
      evidence = 'CitationEvidence(row).project'
    } else {
      assert.equal(helper, 'recordCoverage')
      evidence = 'Some(' + observation(value, row) + ')'
    }
    updates.set(slot, 'RecordCoverage(prior.' + slot + ', ' + rowValue(key, row) + ', ' + evidence + ')')
  }

  const locals = new Map()
  const operand = node => arithmetic(node, key => read(locals, key), key => 'totals.' + read(maps, key))
  function evaluate(node) {
    if (ts.isConditionalExpression(node)) {
      return '(if ' + operand(node.condition) + ' then ' + evaluate(node.whenTrue) + ' else ' + evaluate(node.whenFalse) + ')'
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      return '(var pct := ' + evaluate(node.left) + '; if pct.NoPercent? then ' + evaluate(node.right) + ' else pct)'
    }
    if (ts.isNumericLiteral(node)) {
      assert.equal(node.text, '0')
      return 'ZeroPercent'
    }
    if (ts.isCallExpression(node)) return 'HistoryPercent(' + args(node, 'percentOf', 2).map(operand).join(', ') + ')'
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && id(node.name) === 'length') {
      const filter = node.expression
      assert.ok(ts.isCallExpression(filter) && !filter.questionDotToken && filter.arguments.length === 1)
      assert.equal(id(filter.arguments[0]), 'Boolean')
      assert.ok(ts.isPropertyAccessExpression(filter.expression) && !filter.expression.questionDotToken && id(filter.expression.name) === 'filter')
      const array = filter.expression.expression
      assert.ok(ts.isArrayLiteralExpression(array) && array.elements.length === 1 && ts.isSpreadElement(array.elements[0]))
      const values = array.elements[0].expression
      assert.ok(ts.isCallExpression(values))
      const [name] = field(values.expression)
      args(values, [name, 'values'], 0)
      const slot = read(maps, name)
      return 'CountKeys(' + slot + 'Order, TrueIds(totals.' + slot + '))'
    }
    return operand(node)
  }
  const output = tail.pop()
  const assignments = tail.map((statement, index) => {
    const [key, node] = decl(statement)
    const expression = evaluate(node)
    const variable = 'v' + index
    locals.set(key, variable)
    return '  var ' + variable + ' := ' + expression + ';'
  })
  const fields = ['runId', 'createdAt', 'citedCount', 'totalCount', 'citationNotMeasuredCount', 'citationRate', 'mentionedCount', 'mentionRate', 'status']
  const values = record(output, fields, node => {
    if (ts.isIdentifier(node)) return read(locals, id(node))
    const [source, key] = field(node)
    assert.ok(source === run && ['id', 'createdAt', 'status'].includes(key))
    return 'run.' + key
  })
  return `
function HistoryMaps(xs: seq<GaugeRow>): HistorySignals
  decreases |xs|
{
  if |xs| == 0 then HistorySignals(map[], map[]) else
  var prior := HistoryMaps(xs[..|xs|-1]);
  var row := xs[|xs|-1];
  HistorySignals(${read(updates, 'cites')}, ${read(updates, 'names')})
}

ghost function HistoryEntry(run: HistoryRun, xs: seq<GaugeRow>, citesOrder: seq<string>, namesOrder: seq<string>): HistoryResult {
  var totals := HistoryMaps(xs);
${assignments.join('\n')}
  HistoryResult(${values})
}
`
}

function source(tree, imports) {
  const bindings = new Set(['Map', 'Set', 'Boolean', 'summarizeObservedQueryCounts', ...Object.keys(imports)])
  const seen = new Set()
  function visit(node) {
    const key = node.name?.text
    if (bindings.has(key)) {
      if (ts.isImportSpecifier(node) || ts.isImportClause(node) || ts.isNamespaceImport(node)) {
        assert.ok(ts.isImportSpecifier(node) && !node.propertyName && !node.isTypeOnly && !node.parent.parent.isTypeOnly)
        assert.equal(node.parent.parent.parent.moduleSpecifier.text, imports[key])
        seen.add(key)
      } else if (ts.isVariableDeclaration(node) || ts.isParameterDeclaration(node) || ts.isBindingElement(node)
        || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
        assert.ok(key === 'summarizeObservedQueryCounts' && node.parent === tree && ts.isFunctionDeclaration(node), key)
      }
    }
    node.forEachChild(visit)
  }
  visit(tree)
  assert.deepEqual(seen, new Set(Object.keys(imports)))
  return key => {
    const found = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === key)
    assert.equal(found.length, 1, key)
    const [fn] = found
    assert.ok(fn.body && !fn.asteriskToken && fn.modifiers?.length === 1 && fn.modifiers[0].kind === ts.SyntaxKind.ExportKeyword)
    return fn
  }
}

// A string sequence represents an arbitrary series only if neither the
// observations nor their types are inspected. Reject aliases and element reads.
function lengthOnly(tree) {
  const fn = source(tree, {})('isTrendBaseline')
  const [series] = inputs(fn, 1)
  const type = fn.parameters[0].type
  assert.ok(ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword)
  assert.ok(ts.isArrayTypeNode(type.type) && type.type.elementType.kind === ts.SyntaxKind.UnknownKeyword)
  function visit(node) {
    if (ts.isIdentifier(node)) {
      assert.notEqual(node.text, 'arguments')
      if (node.text === series) assert.deepEqual(field(node.parent), [series, 'length'])
    }
    node.forEachChild(visit)
  }
  visit(fn.body)
  assert.equal(MIN_TREND_POINTS, 4)
}

export function metricsProof() {
  assert.deepEqual(Object.values(QueryClasses).sort(), ['branded', 'non-brand'])
  assert.deepEqual(Object.values(CitationStates).sort(), ['cited', 'not-cited', 'not-measured'])
  const counts = contracts + 'query-counts.ts'
  const steps = []
  const jobs = [{ file: counts }, { file: 'packages/intelligence/src/run-history.ts' }, { file: contracts + 'trend-stability.ts' }]
  for (const { tree, rule } of proofSources(jobs)) {
    if (rule.file === contracts + 'trend-stability.ts') {
      lengthOnly(tree)
    } else if (rule.file === counts) {
      const fn = source(tree, { CitationStates: './run.js', QueryClasses: './query-class.js', isCitationStateMeasured: './citation-measurement.js' })
      steps.push(countQueries(fn('summarizeObservedQueryCounts')), classCounts(fn('summarizeObservedQueryCountsByClass')))
    } else {
      const fn = source(tree, { recordCoverage: './query-coverage.js', recordCitation: './query-coverage.js', percentOf: '@canonry/canonry-contracts' })
      steps.push(history(fn('buildRunHistory')))
    }
  }
  return steps.join('\n') + readFileSync(new URL('./metrics.dfy', import.meta.url), 'utf8')
}
