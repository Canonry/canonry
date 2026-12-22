// Split text recognition (DFA equivalence) from range checks (Z3). Number,
// isSafeInteger, trim and getString are primitives. Consider even impossible
// combinations of the lexical decision and the binary64 conversion.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { discoveryRunRequestSchema, parseDecimalInteger } from '../../packages/contracts/src/index.ts'
import { parseDecimalInteger as decimalImplementation } from '../../packages/contracts/src/decimal-integer.ts'
import { fp } from './float.mjs'
import { verifyLanguage } from './language.mjs'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, method, name } from './syntax.mjs'

const signed = '(?:[+]|-)?'
const integer = '[0-9][0-9]*'
const decimal = '(?:[0-9]*[.][0-9]+|[0-9]+[.]?)'
const limit = fp(1)
const zero = fp(0)
const contracts = '@canonry/canonry-contracts'

function fn(tree, id, args, defaults = {}) {
  const matches = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === id)
  assert.equal(matches.length, 1, id)
  const [definition] = matches
  assert.ok(!definition.asteriskToken && !definition.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
  assert.deepEqual(definition.parameters.map(p => {
    const arg = name(p.name)
    assert.ok(!p.dotDotDotToken)
    assert.equal(p.initializer?.getText(), defaults[arg])
    return arg
  }), args)
  return definition
}

function variable(stmt, id) {
  const [binding, value] = declaration(stmt)
  assert.equal(binding, id)
  return value
}

function property(node, key) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken && name(node.name) === key)
  return node.expression
}

function recognize(expr, value, grammar) {
  assert.ok(ts.isCallExpression(expr) && !expr.questionDotToken && expr.arguments.length === 1)
  assert.equal(name(expr.arguments[0]), value)
  const pattern = property(expr.expression, 'test')
  assert.ok(ts.isRegularExpressionLiteral(pattern))
  verifyLanguage(value, pattern.getText(), grammar)
  return 'syntaxOK'
}

function converted(expr, value) {
  assert.equal(name(call(expr, 'Number', 1)[0]), value)
}

const operators = new Map([['&&', 'and'], ['||', 'or'], ['>=', 'fp.geq'], ['<=', 'fp.leq'], ['>', 'fp.gt'], ['<', 'fp.lt']])
function condition(expr, env) {
  if (ts.isParenthesizedExpression(expr)) return condition(expr.expression, env)
  if (ts.isIdentifier(expr)) {
    const symbol = env.get(name(expr))
    assert.ok(symbol, expr.getText())
    return symbol
  }
  if (ts.isNumericLiteral(expr)) return fp(Number(expr.getText().replaceAll('_', '')))
  if (ts.isConditionalExpression(expr)) {
    return '(ite ' + [expr.condition, expr.whenTrue, expr.whenFalse].map(x => condition(x, env)).join(' ') + ')'
  }
  if (ts.isCallExpression(expr)) {
    if (expr.expression.name?.text === 'test') {
      assert.ok(env.has('grammar'))
      return recognize(expr, env.get('value'), env.get('grammar'))
    }
    assert.equal(name(method(expr, 'Number', 'isSafeInteger', 1)[0]), 'parsed')
    return 'safe'
  }
  assert.ok(ts.isBinaryExpression(expr), expr.getText())
  const token = expr.operatorToken.getText()
  if (token === '===' && ts.isStringLiteral(expr.right)) {
    assert.equal(name(expr.left), 'key')
    assert.ok(['limit', 'offset'].includes(expr.right.text))
    return expr.right.text === 'limit' ? 'isLimit' : '(not isLimit)'
  }
  if (token === '!==' && expr.right.kind === ts.SyntaxKind.NullKeyword) {
    assert.equal(name(expr.left), 'parsed')
    assert.ok(env.has('present'))
    return env.get('present')
  }
  const op = operators.get(token)
  assert.ok(op, token)
  return '(' + op + ' ' + condition(expr.left, env) + ' ' + condition(expr.right, env) + ')'
}

function absent(stmt, value) {
  assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isReturnStatement(stmt.thenStatement))
  const check = stmt.expression
  assert.ok(ts.isBinaryExpression(check) && check.operatorToken.getText() === '===')
  assert.equal(name(check.left), value)
  assert.equal(name(check.right), 'undefined')
  assert.equal(name(stmt.thenStatement.expression), 'undefined')
}

function optionRead(read, missing) {
  const [values, key] = call(variable(read, 'value'), 'getString', 2)
  assert.equal(name(property(values, 'values')), 'input')
  assert.equal(name(key), 'key')
  absent(missing, 'value')
}

function accepts(stmt) {
  assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isReturnStatement(stmt.thenStatement))
  assert.equal(name(stmt.thenStatement.expression), 'parsed')
  return stmt.expression
}

function rejects(stmt) {
  assert.ok(ts.isThrowStatement(stmt) && ts.isCallExpression(stmt.expression) && !stmt.expression.questionDotToken)
  assert.equal(name(stmt.expression.expression), 'usageError')
}

function integerCondition(tree) {
  assert.equal(parseDecimalInteger, decimalImplementation)
  const [guard, ...body] = fn(tree, 'parseDecimalInteger', ['raw']).body.statements
  assert.ok(ts.isIfStatement(guard) && !guard.elseStatement && ts.isReturnStatement(guard.thenStatement))
  assert.equal(guard.thenStatement.expression.kind, ts.SyntaxKind.NullKeyword)
  const test = guard.expression
  assert.ok(ts.isBinaryExpression(test) && test.operatorToken.getText() === '!==')
  assert.ok(ts.isTypeOfExpression(test.left) && name(test.left.expression) === 'raw')
  assert.ok(ts.isStringLiteral(test.right) && test.right.text === 'string')
  assert.equal(body.length, 3)
  method(variable(body[0], 'decimal'), 'raw', 'trim', 0)
  converted(variable(body[1], 'parsed'), 'decimal')
  assert.ok(ts.isReturnStatement(body[2]))
  const result = body[2].expression
  assert.ok(ts.isConditionalExpression(result) && name(result.whenTrue) === 'parsed' && result.whenFalse.kind === ts.SyntaxKind.NullKeyword)
  return condition(result.condition, new Map([['value', 'decimal'], ['grammar', signed + integer]]))
}

function signedClaim(tree, present, positive) {
  const id = positive ? 'positiveIntegerFlag' : 'parseIntegerOption'
  const def = positive
    ? fn(tree, id, ['value', 'message', 'maximum'], { maximum: 'Number.MAX_SAFE_INTEGER' })
    : fn(tree, id, ['input', 'key', 'config'])
  const stmts = [...def.body.statements]
  if (!positive) optionRead(stmts.shift(), stmts.shift())
  assert.equal(stmts.length, 3)
  assert.equal(name(call(variable(stmts[0], 'parsed'), 'parseDecimalInteger', 1)[0]), 'value')
  rejects(stmts[2])
  const env = new Map([['parsed', 'n'], ['present', present], ['maximum', 'cap']])
  const actual = condition(accepts(stmts[1]), env)
  const expected = positive ? `(and syntaxOK safe (fp.geq cap n) (fp.leq ${limit} n))` : '(and syntaxOK safe)'
  return { name: id, variables: { syntaxOK: 'Bool', safe: 'Bool', cap: 'Float64', n: 'Float64' }, actual, expected }
}

function pageClaim(tree) {
  const id = 'parsePageOption'
  const def = fn(tree, id, ['input', 'key', 'usage', 'maxLimit', 'command'], { maxLimit: '500' })
  const stmts = def.body.statements
  assert.equal(stmts.length, 6)
  optionRead(stmts[0], stmts[1])
  converted(variable(stmts[2], 'parsed'), 'value')
  const actual = condition(variable(stmts[3], 'valid'), new Map([['parsed', 'n'], ['maxLimit', 'cap'], ['value', 'value'], ['grammar', integer]]))
  const refusal = stmts[4]
  assert.ok(ts.isIfStatement(refusal) && !refusal.elseStatement && ts.isBlock(refusal.thenStatement))
  assert.ok(ts.isPrefixUnaryExpression(refusal.expression) && refusal.expression.operator === ts.SyntaxKind.ExclamationToken)
  assert.equal(name(refusal.expression.operand), 'valid')
  const failure = [...refusal.thenStatement.statements]
  rejects(failure.pop())
  for (const statement of failure) declaration(statement)
  assert.ok(ts.isReturnStatement(stmts[5]) && name(stmts[5].expression) === 'parsed')
  return { name: id, variables: { syntaxOK: 'Bool', safe: 'Bool', n: 'Float64', cap: 'Float64', isLimit: 'Bool' }, actual,
    expected: `(and syntaxOK safe (=> isLimit (and (fp.leq ${limit} n) (fp.geq cap n))) (=> (not isLimit) (fp.leq ${zero} n)))` }
}

function thresholdClaim(tree) {
  const id = 'parseDedupThreshold'
  imported(tree, contracts, 'discoveryRunRequestSchema')
  const body = fn(tree, id, ['raw', 'command', 'usage']).body.statements
  assert.equal(body.length, 5)
  absent(body[0], 'raw')
  method(variable(body[1], 'decimal'), 'raw', 'trim', 0)
  const expr = variable(body[2], 'parsed')
  assert.ok(ts.isConditionalExpression(expr) && name(expr.whenFalse) === 'undefined')
  recognize(expr.condition, 'decimal', signed + decimal + '(?:[Ee]' + signed + integer + ')?')
  const check = expr.whenTrue
  assert.ok(ts.isCallExpression(check) && !check.questionDotToken && check.arguments.length === 1)
  assert.equal(name(property(property(property(check.expression, 'safeParse'), 'dedupThreshold'), 'shape')), 'discoveryRunRequestSchema')
  converted(check.arguments[0], 'decimal')
  const success = body[3]
  assert.ok(ts.isIfStatement(success) && !success.elseStatement && ts.isReturnStatement(success.thenStatement))
  assert.ok(ts.isPropertyAccessExpression(success.expression) && success.expression.questionDotToken)
  assert.equal(name(success.expression.expression), 'parsed')
  assert.equal(name(success.expression.name), 'success')
  assert.equal(name(property(success.thenStatement.expression, 'data')), 'parsed')
  rejects(body[4])
  const option = discoveryRunRequestSchema.shape.dedupThreshold
  assert.equal(option.type, 'optional')
  assert.ok(!option.def.checks?.length)
  const schema = option.unwrap()
  assert.ok(schema.type === 'number' && !schema.def.coerce)
  const bounds = schema.def.checks.map(({ _zod: { def } }) => {
    assert.ok(!def.when && (def.check === 'greater_than' || def.check === 'less_than'))
    const op = def.check === 'greater_than' ? 'g' : 'l'
    return '(fp.' + op + (def.inclusive ? 'eq' : 't') + ' n ' + fp(def.value) + ')'
  })
  return { name: id, variables: { n: 'Float64' }, actual: '(and ' + bounds.join(' ') + ')', expected: `(and (fp.geq ${limit} n) (fp.leq ${zero} n))` }
}

export const cliNumberRules = [
  { file: 'packages/contracts/src/decimal-integer.ts', name: 'parseDecimalInteger' },
  { file: 'packages/canonry/src/cli-command-helpers.ts', name: 'parseIntegerOption' },
  { file: 'packages/canonry/src/cli-command-helpers.ts', name: 'positiveIntegerFlag' },
  { file: 'packages/canonry/src/cli-command-helpers.ts', name: 'parsePageOption' },
  { file: 'packages/canonry/src/cli-commands/discover.ts', name: 'parseDedupThreshold' },
]

export function cliNumberClaims() {
  let present
  const claims = []
  for (const { rule, tree } of proofSources(cliNumberRules)) {
    for (const key of ['Number', 'undefined']) assert.ok(!declarations(tree).has(key))
    if (rule.name === 'parseDecimalInteger') {
      present = integerCondition(tree)
    } else if (rule.name === 'parseDedupThreshold') {
      imported(tree, '../cli-error.js', 'usageError')
      claims.push(thresholdClaim(tree))
    } else {
      imported(tree, './cli-error.js', 'usageError')
      imported(tree, contracts, 'parseDecimalInteger')
      assert.ok(present)
      claims.push(rule.name === 'parsePageOption' ? pageClaim(tree) : signedClaim(tree, present, rule.name === 'positiveIntegerFlag'))
    }
  }
  return claims
}
