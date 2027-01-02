// Translate the citation fold and the coverage and gap map writes. The
// induction then quantifies over histories of normalized observations. It
// assumes standard Map semantics, typed snapshots and one visit per row.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as ts from 'typescript/ast'
import { acquireParser } from './sources.mjs'
import { CitationStates } from '../../packages/contracts/src/run.ts'
import { binary, call, declaration, method, name } from './syntax.mjs'

// Inventory the same production functions the history translator reads.
const intelligence = 'packages/intelligence/src/'
export const visibilityRules = [
  { file: 'packages/contracts/src/citation-measurement.ts', name: 'combineCitationStates' },
  { file: intelligence + 'query-coverage.ts', name: 'recordCoverage' },
  { file: intelligence + 'query-coverage.ts', name: 'recordCitation' },
  { file: intelligence + 'visibility-score.ts', name: 'buildVisibilityScore' },
  { file: intelligence + 'mention-coverage.ts', name: 'buildMentionCoverage' },
  { file: intelligence + 'gap-query-score.ts', name: 'buildGapQueryScore' },
  { file: intelligence + 'gap-query-score.ts', name: 'buildMentionGapScore' },
  { file: intelligence + 'gap-query-score.ts', name: 'countGaps' },
]
export const visibilityLemmas = ['ConfiguredProviderCount', 'CoverageWarnings']

// A return ends iteration, while an assignment only updates the accumulator.
// Preserve that distinction for every prefix, including the empty iterable.
function citationFold(fn) {
  const imports = fn.parent.statements.filter(ts.isImportDeclaration)
    .filter(s => s.moduleSpecifier.text === './run.js' && !s.importClause?.isTypeOnly)
    .flatMap(s => [...(s.importClause?.namedBindings?.elements ?? [])])
  for (const id of ['CitationState', 'CitationStates']) {
    assert.ok(imports.some(i => !i.propertyName && name(i.name) === id && (id === 'CitationState' || !i.isTypeOnly)))
  }
  const constructors = new Map([['cited', 'SourceHit'], ['not-cited', 'SourceMiss'], ['not-measured', 'NoSource']])
  assert.deepEqual(Object.values(CitationStates).sort(), [...constructors.keys()].sort())
  assert.ok(fn.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
  assert.equal(fn.parameters.length, 1)
  const [input] = fn.parameters
  assert.ok(!input.dotDotDotToken && !input.initializer && !input.questionToken && !fn.typeParameters)
  assert.ok(ts.isTypeReferenceNode(input.type) && name(input.type.typeName) === 'Iterable')
  assert.equal(input.type.typeArguments.length, 1)
  const [element] = input.type.typeArguments
  assert.ok(ts.isTypeReferenceNode(element) && name(element.typeName) === 'CitationState' && !element.typeArguments)
  assert.equal(fn.body.statements.length, 3)
  const [init, each, result] = fn.body.statements
  assert.ok(ts.isVariableStatement(init) && (init.declarationList.flags & ts.NodeFlags.Let))
  assert.equal(init.declarationList.declarations.length, 1)
  const [accumulator] = init.declarationList.declarations
  assert.ok(accumulator.initializer.kind === ts.SyntaxKind.NullKeyword)
  assert.ok(ts.isReturnStatement(result) && name(result.expression) === name(accumulator.name))
  assert.ok(ts.isForOfStatement(each) && !each.awaitModifier && ts.isBlock(each.statement))
  assert.equal(name(each.expression), name(input.name))
  assert.ok(ts.isVariableDeclarationList(each.initializer) && (each.initializer.flags & ts.NodeFlags.Const))
  assert.equal(each.initializer.declarations.length, 1)
  const [item] = each.initializer.declarations
  assert.ok(!item.initializer)
  assert.equal(new Set([name(item.name), name(input.name), name(accumulator.name), 'CitationStates']).size, 4)
  function expression(node) {
    if (ts.isIdentifier(node) && node.text === name(item.name)) return 'Some(current)'
    if (ts.isIdentifier(node) && node.text === name(accumulator.name)) return 'prior.combined'
    if (node.kind === ts.SyntaxKind.NullKeyword) return 'None'
    if (ts.isBinaryExpression(node)) return binary(node, expression)
    let key
    if (ts.isPropertyAccessExpression(node)) key = field(node, 'CitationStates')
    else {
      assert.ok(ts.isElementAccessExpression(node) && !node.questionDotToken && ts.isStringLiteral(node.argumentExpression))
      assert.equal(name(node.expression), 'CitationStates')
      key = node.argumentExpression.text
    }
    const constructor = constructors.get(CitationStates[key])
    assert.ok(constructor)
    return 'Some(' + constructor + ')'
  }
  assert.equal(each.statement.statements.length, 2)
  const [stop, write] = each.statement.statements
  assert.ok(ts.isIfStatement(stop) && !stop.elseStatement && ts.isReturnStatement(stop.thenStatement))
  assert.ok(ts.isIfStatement(write) && !write.elseStatement && ts.isExpressionStatement(write.thenStatement))
  const assignment = write.thenStatement.expression
  assert.ok(ts.isBinaryExpression(assignment) && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken)
  assert.equal(name(assignment.left), name(accumulator.name))
  return `function CombineCitationStates(xs: seq<CitationObservation>): CitationProgress
  decreases |xs|
{
  if |xs| == 0 then CitationProgress(false, None) else
  var prior := CombineCitationStates(xs[..|xs|-1]);
  var current := xs[|xs|-1];
  if prior.done then prior
  else if ${expression(stop.expression)} then CitationProgress(true, ${expression(stop.thenStatement.expression)})
  else CitationProgress(false, if ${expression(write.expression)} then ${expression(assignment.right)} else prior.combined)
}`
}

// Map absence and the unavailable observation each have two states in
// their own type (None or Some). They never share a TypeScript variable.
function recordUpdate(fn) {
  const [map, key, observed] = fn.parameters.map(p => name(p.name))
  const statements = fn.body.statements
  assert.equal(statements.length, 3)
  const [previous, read] = declaration(statements[0])
  const [readKey] = method(read, map, 'get', 1)
  assert.equal(name(readKey), key)
  const [next, compute] = declaration(statements[1])
  const [prior, current] = call(compute, 'nextCoverage', 2)
  const names = new Map([[previous, 'before'], [next, 'after'], [observed, 'observation'], ['undefined', 'None']])
  function expression(node) {
    if (ts.isIdentifier(node) && names.has(node.text)) return names.get(node.text)
    return binary(node, expression)
  }
  assert.equal(name(prior), previous)
  assert.equal(name(current), observed)
  const guard = statements[2]
  assert.ok(ts.isIfStatement(guard) && !guard.elseStatement && ts.isExpressionStatement(guard.thenStatement))
  const [writeKey, value] = method(guard.thenStatement.expression, map, 'set', 2)
  assert.equal(name(writeKey), key)
  return `function RecordCoverage<K(==)>(m: map<K, bool>, key: K, observation: Option<bool>): map<K, bool>
{
  var before := if key in m then Some(m[key]) else None;
  var after := nextCoverage(before, observation);
  if ${expression(guard.expression)} then m[key := ${expression(value)}.value] else m
}`
}

function emptyMap(fn, variable, before) {
  const at = fn.body.statements.indexOf(before)
  const declarations = fn.body.statements.slice(0, at)
    .filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations])
    .filter(d => ts.isIdentifier(d.name) && d.name.text === variable)
  assert.equal(declarations.length, 1, variable)
  const value = declarations[0].initializer
  assert.ok(value && ts.isNewExpression(value) && name(value.expression) === 'Map' && value.arguments?.length === 0)
}

function loop(fn, map) {
  const loops = fn.body.statements.filter(ts.isForOfStatement)
  assert.equal(loops.length, 1)
  const [iteration] = loops
  emptyMap(fn, map, iteration)
  assert.ok(ts.isBlock(iteration.statement) && !iteration.awaitModifier)
  assert.equal(name(iteration.expression), 'snapshots')
  const [item] = iteration.initializer.declarations
  return [name(item.name), [...iteration.statement.statements]]
}

function field(node, object) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  assert.equal(name(node.expression), object)
  return name(node.name)
}

function signal(node, snap, state) {
  assert.ok(ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
  if (node.right.kind === ts.SyntaxKind.TrueKeyword) {
    assert.equal(field(node.left, snap), 'answerMentioned')
    return '(row.answerMentioned == Value(true))'
  }
  if (state) assert.equal(name(node.left), state)
  else assert.equal(field(node.left, snap), 'citationState')
  assert.equal(field(node.right, 'CitationStates'), 'cited')
  return '(row.citationState == ' + JSON.stringify(CitationStates.cited) + ')'
}

function citationInput(fn) {
  const [map, key, state] = fn.parameters.map(p => name(p.name))
  assert.equal(fn.body.statements.length, 1)
  assert.ok(ts.isExpressionStatement(fn.body.statements[0]))
  const [target, id, input] = call(fn.body.statements[0].expression, 'recordCoverage', 3)
  assert.equal(name(target), map)
  assert.equal(name(id), key)
  assert.ok(ts.isConditionalExpression(input) && input.whenFalse.kind === ts.SyntaxKind.NullKeyword)
  assert.equal(name(call(input.condition, 'isCitationStateMeasured', 1)[0]), state)
  return `(if isCitationStateMeasured(row.citationState) then Some(${signal(input.whenTrue, null, state)}) else None)`
}

function coverageInput(fn, citation) {
  const [snap, statements] = loop(fn, citation ? 'queryCited' : 'queryMentioned')
  assert.equal(statements.length, citation ? 2 : 1)
  assert.ok(statements.every(ts.isExpressionStatement))
  if (citation) {
    const [id] = method(statements[0].expression, 'answeredQueries', 'add', 1)
    assert.equal(field(id, snap), 'queryId')
  }
  const [map, key, input] = call(statements.at(-1).expression, citation ? 'recordCitation' : 'recordCoverage', 3)
  assert.equal(name(map), citation ? 'queryCited' : 'queryMentioned')
  assert.equal(field(key, snap), 'queryId')
  if (!citation) return 'Some(' + signal(input, snap) + ')'
  assert.equal(field(input, snap), 'citationState')
  return citationInput(citation)
}

function gapInput(fn) {
  const [snap, statements] = loop(fn, 'byQuery')
  assert.ok(statements.length === 1 || statements.length === 2)
  let guard = ''
  if (statements.length === 2) {
    const skip = statements[0]
    assert.ok(ts.isIfStatement(skip) && !skip.elseStatement && ts.isContinueStatement(skip.thenStatement) && !skip.thenStatement.label)
    assert.ok(ts.isPrefixUnaryExpression(skip.expression) && skip.expression.operator === ts.SyntaxKind.ExclamationToken)
    const [arg] = call(skip.expression.operand, 'isCitationStateMeasured', 1)
    assert.equal(field(arg, snap), 'citationState')
    guard = 'if !isCitationStateMeasured(row.citationState) then gaps else '
  }
  assert.ok(ts.isExpressionStatement(statements.at(-1)))
  const [key, value] = method(statements.at(-1).expression, 'byQuery', 'set', 2)
  assert.equal(field(key, snap), 'queryId')
  const [prior, project, count] = call(value, 'addGapEvidence', 3)
  assert.equal(field(method(prior, 'byQuery', 'get', 1)[0], snap), 'queryId')
  assert.ok(ts.isPropertyAccessExpression(count) && !count.questionDotToken && name(count.name) === 'length')
  const rivals = field(count.expression, snap)
  assert.ok(['citedCompetitorDomains', 'mentionedCompetitorDomains'].includes(rivals))
  return guard + 'gaps[row.queryId := addGapEvidence(previous, ' + signal(project, snap) + ', row.' + rivals + ')]'
}

function update(statement, target) {
  assert.ok(ts.isExpressionStatement(statement))
  const assignment = statement.expression
  assert.ok(ts.isBinaryExpression(assignment) && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken)
  assert.equal(field(assignment.left, 'state'), target)
  return assignment.right
}

// Recognize the per-query traversal and derive the state updates in order.
// Dafny checks the actual arguments, including the run index stored for the
// next tick. The history proof starts after projecting one nonempty query.
function streakUpdate(fn) {
  assert.deepEqual(fn.parameters.map(p => name(p.name)), ['runs', 'threshold'])
  assert.ok(!fn.parameters[0].initializer && name(fn.parameters[1].initializer) === 'PERSISTENT_GAP_THRESHOLD')
  const statements = fn.body.statements
  assert.equal(statements.length, 6)
  const [early, map, runs, list, output, end] = statements
  assert.ok(ts.isIfStatement(early) && !early.elseStatement && ts.isReturnStatement(early.thenStatement))
  const conditionNode = early.expression
  assert.ok(ts.isBinaryExpression(conditionNode) && field(conditionNode.left, 'runs') === 'length')
  const op = conditionNode.operatorToken.getText()
  assert.ok(['<', '<=', '>', '>='].includes(op) && name(conditionNode.right) === 'threshold')
  const emptyArray = node => ts.isArrayLiteralExpression(node) && node.elements.length === 0
  assert.ok(emptyArray(early.thenStatement.expression))
  assert.equal(declaration(map)[0], 'queries')
  emptyMap(fn, 'queries', runs)
  const [target, initList] = declaration(list)
  assert.ok(target === 'result' && emptyArray(initList) && ts.isReturnStatement(end) && name(end.expression) === target)
  function fields(iteration) {
    assert.ok(ts.isForOfStatement(iteration) && ts.isBlock(iteration.statement) && !iteration.awaitModifier)
    const [bound] = iteration.initializer.declarations
    return bound.name.elements.map(e => {
      assert.ok(ts.isBindingElement(e) && !e.propertyName && !e.dotDotDotToken && !e.initializer)
      return name(e.name)
    })
  }
  assert.deepEqual(fields(runs), ['index', 'run'])
  method(runs.expression, 'runs', 'entries', 0)
  assert.equal(runs.statement.statements.length, 1)
  const [answers] = runs.statement.statements
  assert.deepEqual(fields(answers), ['query', 'cited'])
  assert.equal(field(answers.expression, 'run'), 'snapshots')
  assert.equal(answers.statement.statements.length, 6)
  const [empty, read, init, skip, streak, measured] = answers.statement.statements
  function unless(node, id) {
    assert.ok(ts.isIfStatement(node) && !node.elseStatement)
    assert.ok(ts.isPrefixUnaryExpression(node.expression) && node.expression.operator === ts.SyntaxKind.ExclamationToken)
    assert.equal(name(node.expression.operand), id)
  }
  unless(empty, 'query')
  assert.ok(ts.isContinueStatement(empty.thenStatement) && !empty.thenStatement.label)
  assert.ok(ts.isVariableStatement(read) && read.declarationList.declarations.length === 1)
  const [state] = read.declarationList.declarations
  assert.equal(name(state.name), 'state')
  assert.equal(name(method(state.initializer, 'queries', 'get', 1)[0]), 'query')
  unless(init, 'state')
  assert.ok(ts.isBlock(init.thenStatement) && init.thenStatement.statements.length === 2)
  const [start, insert] = init.thenStatement.statements
  assert.ok(ts.isExpressionStatement(start) && ts.isExpressionStatement(insert))
  const initial = start.expression
  assert.ok(ts.isBinaryExpression(initial) && initial.operatorToken.kind === ts.SyntaxKind.EqualsToken && name(initial.left) === 'state')
  assert.ok(ts.isObjectLiteralExpression(initial.right) && initial.right.properties.length === 2)
  const values = new Map(initial.right.properties.map(property => {
    assert.ok(ts.isPropertyAssignment(property))
    const literal = property.initializer.getText()
    assert.match(literal, /^-?\d+$/)
    return [name(property.name), literal]
  }))
  assert.deepEqual(method(insert.expression, 'queries', 'set', 2).map(name), ['query', 'state'])
  assert.ok(ts.isIfStatement(skip) && !skip.elseStatement && ts.isContinueStatement(skip.thenStatement) && !skip.thenStatement.label)
  const condition = skip.expression
  assert.ok(ts.isBinaryExpression(condition) && condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
  assert.ok(name(condition.left) === 'cited' && condition.right.kind === ts.SyntaxKind.NullKeyword)
  function argument(node) {
    if (ts.isIdentifier(node) && node.text === 'index') return 'index'
    if (ts.isIdentifier(node) && node.text === 'cited') return 'observed.value'
    if (ts.isPropertyAccessExpression(node)) {
      const property = field(node, 'state')
      assert.ok(['lastMeasured', 'streak'].includes(property))
      return 'current.' + property
    }
    throw new Error('Unsupported persistent gap argument')
  }
  const args = call(update(streak, 'streak'), 'nextGapStreak', 4).map(argument)
  const last = update(measured, 'lastMeasured')
  assert.ok(ts.isIdentifier(last) || ts.isNumericLiteral(last))
  const timestamp = ts.isNumericLiteral(last) ? last.text : argument(last)
  assert.deepEqual(fields(output), ['query', 'state'])
  assert.equal(name(output.expression), 'queries')
  assert.equal(output.statement.statements.length, 2)
  const [result, include] = output.statement.statements
  const [resultName, terminal] = declaration(result)
  assert.equal(resultName, 'streak')
  const [when, count, length, threshold] = call(terminal, 'terminalGap', 4)
  assert.equal(field(when, 'state'), 'lastMeasured')
  assert.equal(field(count, 'state'), 'streak')
  assert.equal(field(length, 'runs'), 'length')
  assert.equal(name(threshold), 'threshold')
  assert.ok(ts.isIfStatement(include) && ts.isBinaryExpression(include.expression))
  assert.ok(name(include.expression.left) === 'streak' && include.expression.right.kind === ts.SyntaxKind.NullKeyword)
  assert.equal(include.expression.operatorToken.kind, ts.SyntaxKind.ExclamationEqualsEqualsToken)
  assert.ok(!include.elseStatement && ts.isBlock(include.thenStatement) && include.thenStatement.statements.length === 1)
  const [push] = include.thenStatement.statements
  assert.ok(ts.isExpressionStatement(push))
  const [entry] = method(push.expression, 'result', 'push', 1)
  assert.ok(ts.isObjectLiteralExpression(entry))
  assert.deepEqual(entry.properties.map(p => {
    assert.ok(ts.isShorthandPropertyAssignment(p))
    return name(p.name)
  }).sort(), ['query', 'streak', 'threshold'])
  return `function InitialGap(): GapHistory { GapHistory(${values.get('lastMeasured')}, ${values.get('streak')}) }
function RecordRun(current: GapHistory, index: nat, observed: Option<bool>): GapHistory {
  if observed.None? then current else GapHistory(${timestamp}, nextGapStreak(${args.join(', ')}))
}
function PublishGap(state: GapHistory, size: nat, threshold: int): Option<int> {
  if size ${op} threshold then None else terminalGap(state.lastMeasured, state.streak, size, threshold)
}`
}

// countGaps is a reduction over values. Extract its filter, initializer,
// increment and return, rejecting any extra statements or early exits.
function gapFilter(fn) {
  assert.equal(fn.body.statements.length, 3)
  const [init, each, result] = fn.body.statements
  assert.ok(ts.isVariableStatement(init) && init.declarationList.declarations.length === 1)
  const [counter] = init.declarationList.declarations
  assert.ok(ts.isNumericLiteral(counter.initializer) && Number(counter.initializer.text) === 0)
  assert.ok(ts.isReturnStatement(result) && name(result.expression) === name(counter.name))
  assert.ok(ts.isForOfStatement(each) && !each.awaitModifier && ts.isBlock(each.statement))
  method(each.expression, name(fn.parameters[0].name), 'values', 0)
  assert.equal(each.statement.statements.length, 1)
  const [branch] = each.statement.statements
  assert.ok(ts.isIfStatement(branch) && !branch.elseStatement && ts.isExpressionStatement(branch.thenStatement))
  const step = branch.thenStatement.expression
  assert.ok(ts.isPostfixUnaryExpression(step) && step.operator === ts.SyntaxKind.PlusPlusToken)
  assert.equal(name(step.operand), name(counter.name))
  const cond = branch.expression
  assert.ok(ts.isBinaryExpression(cond) && cond.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
  assert.equal(name(cond.left), name(each.initializer.declarations[0].name))
  assert.ok(ts.isStringLiteral(cond.right))
  assert.match(cond.right.text, /^[a-z-]+$/)
  return 'gaps[k] == ' + JSON.stringify(cond.right.text)
}

function filterHits(node, owner) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken && name(node.name) === 'length')
  const filter = node.expression
  assert.ok(ts.isCallExpression(filter) && !filter.questionDotToken && filter.arguments.length === 1)
  assert.equal(name(filter.arguments[0]), 'Boolean')
  assert.ok(ts.isPropertyAccessExpression(filter.expression) && !filter.expression.questionDotToken)
  assert.equal(name(filter.expression.name), 'filter')
  const values = filter.expression.expression
  assert.ok(ts.isArrayLiteralExpression(values) && values.elements.length === 1 && ts.isSpreadElement(values.elements[0]))
  method(values.elements[0].expression, owner, 'values', 0)
  return 'coverage[k]'
}

// Reject mutation and map aliases outside the recognized fold. Only the
// collector, size reads and reduction may touch the local collection.
function closedFold(fn, owner, reducer) {
  const collect = fn.body.statements.find(ts.isForOfStatement)
  if (reducer) assert.ok(collect.end <= reducer.pos, 'Count read before collection finished')
  function check(node) {
    if (node === collect || node === reducer) return
    if (ts.isIdentifier(node) && node.text === owner) {
      if (ts.isVariableDeclaration(node.parent) && node.parent.name === node) return
      assert.equal(field(node.parent, owner), 'size')
      assert.ok(collect.end <= node.pos, 'Size read before collection finished')
    }
    node.forEachChild(check)
  }
  check(fn.body)
}

// Translate only the early returns that decide whether the gauge has a
// measured denominator. Empty inputs and unanswered citations differ.
function mode(fn, owner, binding) {
  const branches = fn.body.statements.filter(ts.isIfStatement)
  const cases = branches.map(branch => {
    assert.ok(!branch.elseStatement && ts.isBlock(branch.thenStatement) && branch.thenStatement.statements.length === 1)
    const [exit] = branch.thenStatement.statements
    assert.ok(ts.isReturnStatement(exit) && ts.isObjectLiteralExpression(exit.expression))
    const properties = exit.expression.properties
    const values = properties.filter(p => {
      assert.ok(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))
      assert.ok(!['progress', 'providerCoverage'].includes(name(p.name)))
      return name(p.name) === 'value'
    })
    const tones = properties.filter(p => name(p.name) === 'tone')
    assert.ok(tones.length === 1 && ts.isPropertyAssignment(tones[0])
      && ts.isStringLiteral(tones[0].initializer) && tones[0].initializer.text === 'neutral')
    assert.ok(values.length === 1 && ts.isPropertyAssignment(values[0]) && ts.isStringLiteral(values[0].initializer))
    const status = new Map([['No data', 'NoData'], ['Not measured', 'Unmeasured']]).get(values[0].initializer.text)
    assert.ok(status)
    const cond = branch.expression
    assert.ok(ts.isBinaryExpression(cond) && cond.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
    assert.ok(ts.isNumericLiteral(cond.right) && Number(cond.right.text) === 0)
    let test = cond.left
    if (ts.isIdentifier(test)) test = binding(name(test))
    assert.ok(ts.isPropertyAccessExpression(test))
    if (name(test.expression) === 'snapshots') {
      assert.equal(field(test, 'snapshots'), 'length')
      return 'if |xs| == 0 then ' + status
    }
    assert.equal(field(test, owner), 'size')
    return 'if total == 0 then ' + status
  })
  return [...cases, 'Scored'].join(' else ')
}

// The first two substitutions in a scored delta or engine warning are the
// part and the whole. The trailing query inflection stays a runtime check.
function countPair(node, operand) {
  assert.ok(ts.isTemplateExpression(node) && node.head.text === '')
  const [part, whole] = node.templateSpans
  assert.ok(part.literal.text === ' of ' && whole?.literal.text.startsWith(' '))
  return '(' + operand(part.expression) + ', ' + operand(whole.expression) + ')'
}

// count-sites proves the provider projection and the membership filter.
// Carry its count into both published fields. Model the native score tone
// as an arbitrary string, bound to the very same wire score as progress.
function coverageNotice(label, binding, property) {
  function providerOperand(node) {
    if (ts.isIdentifier(node)) {
      assert.equal(name(node), 'runApiProviderCount')
      return 'present'
    }
    assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
    assert.equal(field(node.expression, 'options'), 'configuredApiProviders')
    assert.equal(name(node.name), 'length')
    return '|configured|'
  }
  function choose(node, render) {
    assert.ok(ts.isConditionalExpression(node) && name(node.condition) === 'isPartialProviderRun')
    return '(if partial then ' + render(node.whenTrue) + ' else ' + render(node.whenFalse) + ')'
  }
  const args = call(binding('isPartialProviderRun'), 'partialProviderRun', 2).map(providerOperand)
  const tone = choose(property('tone'), node => {
    if (ts.isStringLiteral(node)) {
      assert.match(node.text, /^[a-z]+$/)
      return JSON.stringify(node.text)
    }
    const [score] = call(node, 'scoreTone', 1)
    assert.equal(name(score), name(property('progress')))
    return 'calculated'
  })
  const warning = choose(property('providerCoverage'), node =>
    ts.isIdentifier(node) && name(node) === 'undefined' ? 'None' : 'Some(' + countPair(node, providerOperand) + ')')
  return `
ghost function ${label}Notice(configured: seq<string>, observed: set<string>, calculated: string): CoverageNotice {
  var present := CountKeys(configured, observed);
  var partial := partialProviderRun(${args.join(', ')});
  CoverageNotice(${tone}, ${warning})
}`
}

// Follow the operands into percentOf, the displayed ratio or count and the
// residual. Rounding and formatting themselves are outside the integer model.
function gauge(fn, label, owner, count, gapPredicate) {
  assert.deepEqual(fn.parameters.map(p => {
    assert.ok(!p.dotDotDotToken && !p.initializer)
    return name(p.name)
  }), gapPredicate ? ['snapshots'] : ['snapshots', 'options'])
  const statements = fn.body.statements
  function binding(id) {
    const vars = statements.filter(s => ts.isVariableStatement(s)
      && s.declarationList.declarations.some(d => ts.isIdentifier(d.name) && d.name.text === id))
    assert.equal(vars.length, 1, id)
    return declaration(vars[0])[1]
  }
  assert.ok(statements.slice(0, -1).every(s => ts.isVariableStatement(s) || ts.isIfStatement(s) || ts.isForOfStatement(s)))
  const result = statements.at(-1)
  assert.ok(ts.isReturnStatement(result) && ts.isObjectLiteralExpression(result.expression))
  function property(key) {
    const properties = result.expression.properties.filter(p => {
      assert.ok(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))
      return name(p.name) === key
    })
    assert.ok(properties.length === 1 && ts.isPropertyAssignment(properties[0]))
    return properties[0].initializer
  }
  assert.equal(field(binding('totalCount'), owner), 'size')
  // The lowered collectors and count-sites read these inputs directly.
  // Reject an alias or side effect that could change either population.
  const allowed = new Set([statements.find(ts.isForOfStatement), ...statements.filter(ts.isIfStatement)])
  if (!gapPredicate) {
    for (const local of ['runProviders', 'runApiProviderCount', 'isPartialProviderRun']) allowed.add(binding(local))
    allowed.add(property('providerCoverage'))
  }
  function checkInput(node) {
    if (allowed.has(node)) return
    if (ts.isIdentifier(node) && ['snapshots', 'options', 'runProviders'].includes(node.text)) {
      assert.ok(ts.isVariableDeclaration(node.parent) && node.parent.name === node)
    }
    node.forEachChild(checkInput)
  }
  checkInput(fn.body)
  closedFold(fn, owner, binding(count))
  if (owner === 'queryCited') closedFold(fn, 'answeredQueries')
  const map = gapPredicate ? 'gaps' : 'coverage'
  let predicate = gapPredicate
  if (gapPredicate) assert.equal(name(call(binding(count), 'countGaps', 1)[0]), owner)
  else predicate = filterHits(binding(count), owner)
  const measures = new Map([[count, 'n'], ['totalCount', 'total']])
  function operand(node) {
    const value = measures.get(name(node))
    assert.ok(value)
    return value
  }
  let score = property('progress')
  if (ts.isIdentifier(score)) score = binding(name(score))
  assert.ok(ts.isBinaryExpression(score) && score.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  assert.ok(ts.isNumericLiteral(score.right) && Number(score.right.text) === 0)
  const [numerator, denominator] = call(score.left, 'percentOf', 2).map(operand)
  const display = property('value')
  const delta = countPair(property('delta'), operand)
  let shown
  if (gapPredicate) {
    assert.deepEqual(call(property('tone'), 'gapTone', 2).map(operand), ['n', 'total'])
    assert.ok(ts.isTemplateExpression(display) && display.head.text === '' && display.templateSpans.length === 1)
    assert.equal(display.templateSpans[0].literal.text, '')
    shown = operand(display.templateSpans[0].expression)
  } else {
    const [ratio] = call(display, 'formatPercent', 1)
    assert.ok(ts.isBinaryExpression(ratio) && ratio.operatorToken.kind === ts.SyntaxKind.SlashToken)
    shown = operand(ratio.left)
    assert.equal(operand(ratio.right), 'total')
  }
  let residual = '0'
  if (owner === 'queryCited') {
    const set = binding('answeredQueries')
    assert.ok(ts.isNewExpression(set) && name(set.expression) === 'Set' && set.arguments?.length === 0)
    const missing = binding('notMeasuredCount')
    assert.ok(ts.isBinaryExpression(missing) && missing.operatorToken.kind === ts.SyntaxKind.MinusToken)
    assert.equal(field(missing.left, 'answeredQueries'), 'size')
    residual = '|Answered(xs)| - ' + operand(missing.right)
  }
  return `ghost function ${label}(xs: seq<QueryEvidence>, order: seq<string>): GaugeOperands {
  var ${map} := Query${gapPredicate ? 'Gaps' : 'Coverage'}(xs);
  var n := CountKeys(order, set k | k in ${map} && ${predicate});
  var total := |${map}|;
  GaugeOperands(${numerator}, ${denominator}, ${shown}, ${delta}, ${residual}, ${mode(fn, owner, binding)})
}` + (gapPredicate ? '' : coverageNotice(label, binding, property))
}

// Built-ins in the supported expressions must be the actual built-ins.
// Validate direct imports as well as declarations local to each fold.
function checkBindings(tree, file) {
  const expected = new Map([
    ['percentOf', '@canonry/canonry-contracts'], ['formatPercent', '@canonry/canonry-contracts'],
    ['CitationStates', '@canonry/canonry-contracts'], ['isCitationStateMeasured', '@canonry/canonry-contracts'],
    ['recordCoverage', './query-coverage.js'], ['recordCitation', './query-coverage.js'],
    ['partialProviderRun', './query-coverage.js'], ['scoreTone', './score-tones.js'], ['gapTone', './score-tones.js'],
  ])
  const globals = new Set(['Map', 'Set', 'Boolean', 'undefined'])
  function visit(node) {
    if (node.name && ts.isIdentifier(node.name)) {
      const id = node.name.text
      if (ts.isImportSpecifier(node) || ts.isImportClause(node) || ts.isNamespaceImport(node)) {
        assert.ok(!globals.has(id), id)
        if (expected.has(id)) {
          assert.ok(ts.isImportSpecifier(node) && !node.propertyName && !node.isTypeOnly)
          assert.equal(node.parent.parent.parent.moduleSpecifier.text, expected.get(id))
        }
      } else if (ts.isVariableDeclaration(node) || ts.isParameterDeclaration(node) || ts.isBindingElement(node)
        || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
        assert.ok(!globals.has(id), id)
        if (expected.has(id)) {
          assert.ok(file === intelligence + 'query-coverage.ts' && expected.get(id) === './query-coverage.js', id)
          assert.ok(ts.isFunctionDeclaration(node) && node.parent === tree, id)
        }
      }
    }
    node.forEachChild(visit)
  }
  visit(tree)
}

export function aggregationProof() {
  const { api, release } = acquireParser()
  const files = new Map()
  function lookup(file, fn) {
    const path = resolve(file)
    if (!files.has(path)) {
      files.set(path, api.createSourceFileFromFile(path))
      if (file.startsWith(intelligence)) checkBindings(files.get(path).sourceFile, file)
    }
    const matches = files.get(path).sourceFile.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === fn)
    assert.equal(matches.length, 1, fn)
    assert.ok(matches[0].body && !matches[0].asteriskToken && !matches[0].modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
    return matches[0]
  }
  try {
    const sources = Object.fromEntries(visibilityRules.map(({ file, name }) => [name, lookup(file, name)]))
    const fold = citationFold(sources.combineCitationStates)
    const streak = streakUpdate(lookup(intelligence + 'persistent-gaps.ts', 'detectPersistentGaps'))
    const updates = recordUpdate(sources.recordCoverage)
    const citations = sources.buildVisibilityScore
    const mentions = sources.buildMentionCoverage
    const gaps = sources.buildGapQueryScore
    const mentionGap = sources.buildMentionGapScore
    const rival = gapFilter(sources.countGaps)
    const cited = coverageInput(citations, sources.recordCitation)
    const mentioned = coverageInput(mentions)
    const citationGaps = gapInput(gaps)
    const mentionGaps = gapInput(mentionGap)
    const induction = readFileSync(new URL('./aggregation.dfy', import.meta.url), 'utf8')
    return `
${fold}
${updates}
${streak}
${gauge(citations, 'CitationScoreInputs', 'queryCited', 'citedCount')}
${gauge(mentions, 'MentionScoreInputs', 'queryMentioned', 'mentionedCount')}
${gauge(gaps, 'CitationGapInputs', 'byQuery', 'gapCount', rival)}
${gauge(mentionGap, 'MentionGapInputs', 'byQuery', 'gapCount', rival)}
${induction}
lemma IndependentSignals(row: GaugeRow, coverage: map<string, bool>, gaps: map<string, string>)
  ensures RecordCoverage(coverage, row.queryId, ${cited}) ==
    RecordCoverage(coverage, row.queryId, CitationEvidence(row).project)
  ensures RecordCoverage(coverage, row.queryId, ${mentioned}) ==
    RecordCoverage(coverage, row.queryId, MentionEvidence(row).project)
  ensures (var previous := if row.queryId in gaps then Some(gaps[row.queryId]) else None;
    ${citationGaps}) == RecordGap(gaps, CitationEvidence(row))
  ensures (var previous := if row.queryId in gaps then Some(gaps[row.queryId]) else None;
    ${mentionGaps}) == RecordGap(gaps, MentionEvidence(row))
{
}
`
  } finally {
    for (const lease of files.values()) lease.dispose()
    release()
  }
}
