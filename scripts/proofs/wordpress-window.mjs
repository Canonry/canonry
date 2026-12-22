// Start with a successfully parsed UTC millisecond floor and the fractional
// second digits. Date, timezone, HTTP and regex behavior stay runtime checks.
// Epoch milliseconds for four-digit years, string lengths and a one-ms step
// are all exactly representable. ASCII digit order is UTF-16 code unit order.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { call, declaration, method, name } from './syntax.mjs'

const file = 'packages/integration-wordpress-traffic/src/client.ts'
export const wordpressWindowRules = ['parseRequestedBoundary', 'wordpressWindowIsOrdered', 'parseRequestedWindow'].map(name => ({ file, name }))
export const wordpressWindowLemmas = ['WpNormalize', 'WpDecimalOrder', 'WpWindow']

function body(tree, id, parameters) {
  const matches = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === id)
  assert.equal(matches.length, 1)
  const fn = matches[0]
  assert.ok(!fn.modifiers && !fn.asteriskToken)
  assert.deepEqual(fn.parameters.map(p => {
    assert.ok(!p.dotDotDotToken && !p.initializer)
    return name(p.name)
  }), parameters)
  return fn.body.statements
}

function pair(expr, token) {
  assert.ok(ts.isBinaryExpression(expr))
  assert.equal(expr.operatorToken.kind, token)
  return [expr.left, expr.right]
}

function integer(node) {
  assert.ok(ts.isNumericLiteral(node) && /^\d$/.test(node.text))
  return node.text
}

function property(node, base, key) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  assert.equal(name(node.expression), base)
  assert.equal(name(node.name), key)
}

// Recognize one backwards scan over the suffix. Each successful guard
// discards exactly its last zero. A short fraction gives an empty slice.
function trim(statements) {
  const [init, loop, slice] = statements
  assert.ok(ts.isVariableStatement(init) && (init.declarationList.flags & ts.NodeFlags.Let))
  const vars = init.declarationList.declarations
  assert.equal(vars.length, 1)
  assert.equal(name(vars[0].name), 'end')
  property(vars[0].initializer, 'fraction', 'length')
  assert.ok(ts.isWhileStatement(loop) && ts.isExpressionStatement(loop.statement))
  const [range, match] = pair(loop.expression, ts.SyntaxKind.AmpersandAmpersandToken)
  const [index, limit] = pair(range, ts.SyntaxKind.GreaterThanToken)
  assert.equal(name(index), 'end')
  assert.equal(integer(limit), '3')
  const [digit, zero] = pair(match, ts.SyntaxKind.EqualsEqualsEqualsToken)
  assert.ok(ts.isStringLiteral(zero) && zero.text === '0')
  assert.ok(ts.isElementAccessExpression(digit) && !digit.questionDotToken && name(digit.expression) === 'fraction')
  const [offset, previous] = pair(digit.argumentExpression, ts.SyntaxKind.MinusToken)
  const [counter, step] = pair(loop.statement.expression, ts.SyntaxKind.MinusEqualsToken)
  assert.equal(name(offset), 'end')
  assert.equal(name(counter), 'end')
  assert.equal(integer(previous), '1')
  assert.equal(integer(step), '1')
  const [key, selection] = declaration(slice)
  assert.equal(key, 'tail')
  const [start, end] = method(selection, 'fraction', 'slice', 2)
  assert.equal(integer(start), '3')
  assert.equal(name(end), 'end')
}

function ceiling(tree) {
  const statements = body(tree, 'parseRequestedBoundary', ['name', 'value'])
  const [floor, guard, init, loop, slice, time, formatted, check, result] = statements.slice(-9)
  const [id, parse] = declaration(floor)
  assert.equal(id, 'floorMs')
  assert.equal(name(method(parse, 'Date', 'parse', 1)[0]), 'whole')
  for (const stmt of [guard, check]) {
    assert.ok(ts.isIfStatement(stmt) && ts.isThrowStatement(stmt.thenStatement) && !stmt.elseStatement)
  }
  trim([init, loop, slice])
  const [key, choice] = declaration(time)
  assert.equal(key, 'timestampMs')
  assert.ok(ts.isConditionalExpression(choice))
  const [input, empty] = pair(choice.condition, ts.SyntaxKind.EqualsEqualsEqualsToken)
  assert.equal(name(input), 'tail')
  assert.ok(ts.isStringLiteral(empty) && empty.text === '')
  assert.equal(name(choice.whenTrue), 'floorMs')
  const [base, amount] = pair(choice.whenFalse, ts.SyntaxKind.PlusToken)
  assert.equal(name(base), 'floorMs')
  const [label, format] = declaration(formatted)
  assert.equal(label, 'utc')
  assert.ok(ts.isCallExpression(format) && !format.arguments.length && !format.questionDotToken)
  assert.ok(ts.isPropertyAccessExpression(format.expression) && name(format.expression.name) === 'toISOString')
  const date = format.expression.expression
  assert.ok(ts.isNewExpression(date) && name(date.expression) === 'Date' && date.arguments.length === 1)
  assert.equal(name(date.arguments[0]), 'timestampMs')
  assert.ok(ts.isReturnStatement(result) && ts.isObjectLiteralExpression(result.expression))
  assert.deepEqual(result.expression.properties.map(p => {
    if (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer) return name(p.name)
    assert.ok(ts.isPropertyAssignment(p) && name(p.name) === 'value')
    return name(p.initializer)
  }), ['floorMs', 'tail', 'utc', 'timestampMs'])
  return 'if |WpTrim(s)| == 0 then ms else ms + ' + integer(amount)
}

function ordering(tree) {
  const args = ['sinceMs', 'sinceTail', 'untilMs', 'untilTail']
  const statements = body(tree, 'wordpressWindowIsOrdered', args)
  assert.ok(statements.length === 1 && ts.isReturnStatement(statements[0]))
  function term(n) {
    if (ts.isParenthesizedExpression(n)) return term(n.expression)
    assert.ok(ts.isBinaryExpression(n))
    const op = n.operatorToken.getText()
    if (op === '&&' || op === '||') return '(' + term(n.left) + ' ' + op + ' ' + term(n.right) + ')'
    const a = name(n.left)
    const b = name(n.right)
    assert.ok(args.includes(a) && args.includes(b) && a.endsWith('Tail') === b.endsWith('Tail'))
    assert.ok(['<', '>', '<=', '>=', '==='].includes(op))
    if (a.endsWith('Tail')) {
      assert.equal(op, '<')
      return 'LexicalCompare(WpTrim(' + a + '), WpTrim(' + b + ')) < 0'
    }
    return a + ' ' + (op === '===' ? '==' : op) + ' ' + b
  }
  return term(statements[0].expression)
}

// Keep the order check on the original instant. Comparing timestampMs
// instead would reject a real interval that contains no whole milliseconds.
function binding(tree) {
  const statements = body(tree, 'parseRequestedWindow', ['options'])
  assert.equal(statements.length, 4)
  for (const [index, key] of ['since', 'until'].entries()) {
    const [local, parse] = declaration(statements[index])
    assert.equal(local, key)
    const [label, source] = call(parse, 'parseRequestedBoundary', 2)
    assert.ok(ts.isStringLiteral(label) && label.text === key)
    property(source, 'options', key)
  }
  const [, , guard, result] = statements
  assert.ok(ts.isIfStatement(guard) && !guard.elseStatement && ts.isBlock(guard.thenStatement))
  assert.ok(guard.thenStatement.statements.length === 1 && ts.isThrowStatement(guard.thenStatement.statements[0]))
  const [both, negation] = pair(guard.expression, ts.SyntaxKind.AmpersandAmpersandToken)
  assert.deepEqual(pair(both, ts.SyntaxKind.AmpersandAmpersandToken).map(name), ['since', 'until'])
  assert.ok(ts.isPrefixUnaryExpression(negation) && negation.operator === ts.SyntaxKind.ExclamationToken)
  const [a, x, b, y] = call(negation.operand, 'wordpressWindowIsOrdered', 4)
  property(a, 'since', 'floorMs')
  property(x, 'since', 'tail')
  property(b, 'until', 'floorMs')
  property(y, 'until', 'tail')
  assert.ok(ts.isReturnStatement(result) && ts.isObjectLiteralExpression(result.expression))
  assert.deepEqual(result.expression.properties.map(p => {
    assert.ok(ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer)
    return name(p.name)
  }), ['since', 'until'])
}

export function wordpressWindowProof() {
  let program = readFileSync(new URL('./wordpress-window.dfy', import.meta.url), 'utf8')
  for (const { tree } of proofSources([{ file }])) {
    binding(tree)
    program += `
ghost function WpCeiling(ms: int, s: seq<int>): int
{
  ${ceiling(tree)}
}

ghost predicate WpOrdered(sinceMs: int, sinceTail: seq<int>, untilMs: int, untilTail: seq<int>)
{
  ${ordering(tree)}
}

lemma WpWindow(a: int, x: seq<int>, b: int, y: seq<int>, tick: int)
  ensures WpDigits(x) && WpDigits(y) ==>
    (WpOrdered(a,x,b,y) <==> (a as real) + WpFraction(x) < (b as real) + WpFraction(y))
  ensures WpDigits(x) ==> (tick >= WpCeiling(a,x) <==> (tick as real) >= (a as real) + WpFraction(x))
  ensures WpDigits(y) ==> (tick < WpCeiling(b,y) <==> (tick as real) < (b as real) + WpFraction(y))
{
  WpNormalize(x);
  WpNormalize(y);
  WpDigitBounds(WpTrim(x));
  WpDigitBounds(WpTrim(y));
  WpDecimalOrder(WpTrim(x), WpTrim(y));
}
`
  }
  return program
}
