// Lower the complete request loop. Calendar parsing and saturating UTC day
// arithmetic are shared contracts, checked at runtime. The only JS arithmetic
// here is subtracting one from a positive safe integer.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, method, name } from './syntax.mjs'

export const amplitudeRules = [{
  file: 'packages/integration-web-analytics/src/providers/amplitude/request.ts',
  name: 'amplitudeRequestRanges',
}]
export const amplitudeLemmas = ['AmplitudePartition', 'AmplitudeCoverage']

function expression(n) {
  if (ts.isIdentifier(n)) {
    assert.ok(['startDate', 'endDate', 'maxDays', 'chunkEnd'].includes(n.text))
    return n.text
  }
  if (ts.isPropertyAccessExpression(n)) {
    assert.ok(!n.questionDotToken && name(n.expression) === 'range' && name(n.name) === 'endDate')
    return 'last'
  }
  if (ts.isNumericLiteral(n)) {
    assert.equal(n.text, '1')
    return '1'
  }
  if (ts.isConditionalExpression(n)) {
    return '(if ' + expression(n.condition) + ' then ' + expression(n.whenTrue) + ' else ' + expression(n.whenFalse) + ')'
  }
  if (ts.isCallExpression(n)) {
    const [day, offset] = call(n, 'shiftIsoCalendarDate', 2)
    return 'AmplitudeShift(' + expression(day) + ', ' + expression(offset) + ', ceiling)'
  }
  assert.ok(ts.isBinaryExpression(n))
  const op = n.operatorToken.getText()
  assert.ok(['<', '<=', '>', '>=', '===', '!==', '-'].includes(op))
  if (op === '-') assert.deepEqual([name(n.left), expression(n.right)], ['maxDays', '1'])
  return '(' + expression(n.left) + ' ' + op.replace('===', '==').replace('!==', '!=') + ' ' + expression(n.right) + ')'
}

function guard(n) {
  assert.ok(ts.isIfStatement(n) && !n.elseStatement && ts.isThrowStatement(n.thenStatement))
  assert.ok(ts.isBinaryExpression(n.expression) && n.expression.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  return [n.expression.left, n.expression.right]
}

function negated(n) {
  assert.ok(ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken)
  return n.operand
}

function lower(tree, id) {
  imported(tree, '@canonry/canonry-contracts', 'isCalendarDate', 'shiftIsoCalendarDate')
  const bindings = declarations(tree)
  assert.ok(!bindings.has('Number') && bindings.get(id) === 1)
  const fn = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === id)
  assert.ok(!fn.asteriskToken && fn.modifiers.length === 1 && fn.modifiers[0].kind === ts.SyntaxKind.ExportKeyword)
  assert.deepEqual(fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken && !p.questionToken)
    return name(p.name)
  }), ['range', 'maxDays'])
  assert.equal(fn.body.statements.length, 5)
  const [size, dates, init, loop, result] = fn.body.statements
  const [unsafe, small] = guard(size)
  assert.equal(name(method(negated(unsafe), 'Number', 'isSafeInteger', 1)[0]), 'maxDays')
  assert.equal(expression(small), '(maxDays < 1)')
  assert.deepEqual(guard(dates).map(n => call(negated(n), 'isCalendarDate', 1)[0].getText()),
    ['range.startDate', 'range.endDate'])
  const [collection, array] = declaration(init)
  assert.ok(collection === 'ranges' && ts.isArrayLiteralExpression(array) && !array.elements.length)
  assert.ok(ts.isReturnStatement(result) && name(result.expression) === collection)
  assert.ok(ts.isForStatement(loop) && !loop.incrementor && ts.isBlock(loop.statement))
  assert.ok(ts.isVariableDeclarationList(loop.initializer) && (loop.initializer.flags & ts.NodeFlags.Let))
  assert.equal(loop.initializer.declarations.length, 1)
  const [cursor] = loop.initializer.declarations
  assert.equal(name(cursor.name), 'startDate')
  assert.equal(cursor.initializer.getText(), 'range.startDate')
  assert.equal(loop.statement.statements.length, 5)
  const [candidate, bound, push, stop, advance] = loop.statement.statements
  const [chunk, chunkExpr] = declaration(candidate)
  const [end, endExpr] = declaration(bound)
  assert.deepEqual([chunk, end], ['chunkEnd', 'endDate'])
  assert.ok(ts.isExpressionStatement(push))
  const [pair] = method(push.expression, collection, 'push', 1)
  assert.ok(ts.isObjectLiteralExpression(pair))
  assert.deepEqual(pair.properties.map(p => {
    assert.ok(ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer)
    return name(p.name)
  }), ['startDate', 'endDate'])
  assert.ok(ts.isIfStatement(stop) && !stop.elseStatement && ts.isBreakStatement(stop.thenStatement) && !stop.thenStatement.label)
  assert.ok(ts.isExpressionStatement(advance) && ts.isBinaryExpression(advance.expression))
  assert.ok(advance.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken && name(advance.expression.left) === 'startDate')
  return { condition: loop.condition, chunk: chunkExpr, end: endExpr, stop: stop.expression, advance: advance.expression.right }
}

export function amplitudeProof() {
  let model = readFileSync(new URL('./amplitude.dfy', import.meta.url), 'utf8')
  for (const { rule, tree } of proofSources(amplitudeRules)) {
    const terms = lower(tree, rule.name)
    model = model.replace(/@(\w+)/g, (_, key) => expression(terms[key]))
  }
  return model
}
