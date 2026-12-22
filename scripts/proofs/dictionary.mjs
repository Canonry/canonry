// External provider IDs survive JSON round trips as record keys. Model
// stable data properties with an arbitrary inherited value for absent keys.
// A record is either nullish, or has the semantics of an ordinary JS object.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, method, name } from './syntax.mjs'

const contracts = 'packages/contracts/src/'
export const dictionaryRules = [
  { file: contracts + 'record.ts', name: 'asRecord' },
  { file: contracts + 'record.ts', name: 'ownValue' },
  { file: contracts + 'provider.ts', name: 'defaultProviderDisplayName', table: 'PROVIDER_DISPLAY_NAMES' },
  { file: contracts + 'model-pointers.ts', name: 'answerEngineName', table: 'ANSWER_ENGINE_NAMES' },
  { file: contracts + 'provider.ts', name: 'getProviderLocationHandling', table: 'PROVIDER_LOCATION_HANDLING' },
]

// All supported operations distinguish only null, arrays, other objects
// (including Error subclasses), and everything else. Tag 1 is the only
// class whose identity should be returned. All other results must be null.
function record(expr, input) {
  function guard(n) {
    if (ts.isParenthesizedExpression(n)) return guard(n.expression)
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) return '(not ' + guard(n.operand) + ')'
    if (ts.isCallExpression(n)) {
      assert.deepEqual(method(n, 'Array', 'isArray', 1).map(name), [input])
      return '(= tag 2)'
    }
    assert.ok(ts.isBinaryExpression(n))
    const op = n.operatorToken.getText()
    if (op === '&&' || op === '||') return '(' + (op === '&&' ? 'and' : 'or') + ' ' + guard(n.left) + ' ' + guard(n.right) + ')'
    assert.ok(op === '===' || op === '!==')
    let match
    if (ts.isTypeOfExpression(n.left)) {
      assert.equal(name(n.left.expression), input)
      assert.ok(ts.isStringLiteral(n.right) && n.right.text === 'object')
      match = '(and (<= 0 tag) (<= tag 2))'
    } else {
      assert.equal(name(n.left), input)
      assert.equal(n.right.kind, ts.SyntaxKind.NullKeyword)
      match = '(= tag 0)'
    }
    return op === '===' ? match : '(not ' + match + ')'
  }
  function result(n) {
    if (ts.isAsExpression(n)) return result(n.expression)
    if (n.kind === ts.SyntaxKind.NullKeyword) return 'false'
    assert.equal(name(n), input)
    return 'true'
  }
  assert.ok(ts.isConditionalExpression(expr))
  return {
    name: 'dictionary.asRecord', variables: { tag: 'Int' },
    actual: '(ite ' + guard(expr.condition) + ' ' + result(expr.whenTrue) + ' ' + result(expr.whenFalse) + ')',
    expected: '(= tag 1)',
  }
}

function lookup(expr) {
  assert.ok(ts.isConditionalExpression(expr) && ts.isBinaryExpression(expr.condition))
  const check = expr.condition
  assert.equal(check.operatorToken.kind, ts.SyntaxKind.AmpersandAmpersandToken)
  assert.equal(check.left.getText(), 'record != null')
  assert.deepEqual(method(check.right, 'Object', 'hasOwn', 2).map(name), ['record', 'key'])
  function value(branch) {
    if (ts.isIdentifier(branch) && name(branch) === 'undefined') return 'missing'
    assert.ok(ts.isElementAccessExpression(branch) && !branch.questionDotToken)
    assert.equal(name(branch.expression), 'record')
    assert.equal(name(branch.argumentExpression), 'key')
    // Include an exceptional result for indexing an absent object. The
    // inherited value and the stored value can differ from each other and
    // from undefined.
    return '(ite present (ite own stored inherited) failed)'
  }
  return '(ite (and present own) ' + value(expr.whenTrue) + ' ' + value(expr.whenFalse) + ')'
}

function fallback(tree, rule, parameter, statements, expr) {
  const bindings = declarations(tree)
  assert.equal(bindings.get('ownValue'), 1)
  assert.equal(bindings.get(rule.table), 1)
  assert.ok(tree.statements.some(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === './record.js'
    && !s.importClause.isTypeOnly && s.importClause.namedBindings?.elements.some(p =>
      !p.propertyName && !p.isTypeOnly && p.name.text === 'ownValue')))
  assert.ok(ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  const [table, key] = call(expr.left, 'ownValue', 2)
  assert.equal(name(table), rule.table)
  if (rule.name === 'getProviderLocationHandling') {
    assert.equal(bindings.get('UNKNOWN_PROVIDER_HANDLING'), 1)
    assert.equal(name(key), parameter)
    assert.equal(name(expr.right), 'UNKNOWN_PROVIDER_HANDLING')
  } else {
    const normalized = parameter + '.trim().toLowerCase()'
    if (statements.length === 2) {
      const [local, value] = declaration(statements[0])
      assert.equal(local, name(key))
      assert.equal(value.getText(), normalized)
    } else assert.equal(key.getText(), normalized)
    assert.equal(expr.right.getText(), parameter + '.charAt(0).toUpperCase() + ' + parameter + '.slice(1)')
  }
}

export function dictionaryClaims() {
  let result
  const claims = []
  for (const { tree, rule } of proofSources(dictionaryRules)) {
    const bindings = declarations(tree)
    assert.ok(!bindings.has('Object') && !bindings.has('undefined'))
    assert.equal(bindings.get(rule.name), 1)
    const fn = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name.text === rule.name)
    assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
    const args = fn.parameters.map(p => {
      assert.ok(!p.initializer && !p.dotDotDotToken && !p.questionToken)
      return name(p.name)
    })
    const list = fn.body.statements
    const ret = list.at(-1)
    assert.ok(ts.isReturnStatement(ret))
    if (rule.name === 'asRecord') {
      assert.ok(!bindings.has('Array') && list.length === 1 && args.length === 1)
      claims.push(record(ret.expression, args[0]))
    } else if (rule.name === 'ownValue') {
      assert.equal(list.length, 1)
      assert.deepEqual(args, ['record', 'key'])
      result = lookup(ret.expression)
      claims.push({
        name: 'dictionary.ownValue',
        variables: { present: 'Bool', own: 'Bool', stored: 'Int', inherited: 'Int', failed: 'Int', missing: 'Int' },
        actual: result, expected: '(ite present (ite own stored missing) missing)',
      })
    } else {
      assert.equal(list.length, rule.name === 'answerEngineName' ? 2 : 1)
      assert.equal(args.length, 1)
      fallback(tree, rule, args[0], list, ret.expression)
    }
  }
  // All three callers use nullish coalescing. Prove it once, with -1
  // representing nullish and arbitrary identities for every other value.
  claims.push({
    name: 'dictionary.fallback',
    variables: { own: 'Bool', stored: 'Int', inherited: 'Int', defaultValue: 'Int' },
    actual: '(let ((present true) (missing (- 1)) (failed (- 2))) (let ((v ' + result + ')) (ite (= v missing) defaultValue v)))',
    expected: '(ite (and own (distinct stored (- 1))) stored defaultValue)',
  })
  return claims
}
