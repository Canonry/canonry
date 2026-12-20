// A source owner is selected across the cited URL, parsed community/profile
// keys and an optional channel lookup. URL parsing and case conversion are
// runtime primitives. Lowercased values are arbitrary symbols in the proof.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { CitedSocialOwners } from '../../packages/contracts/src/cited-social.ts'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, method, name } from './syntax.mjs'

const file = 'packages/contracts/src/cited-social.ts'
export const socialLemmas = ['SocialBoundary', 'MostSpecificSource']

function returns(n) {
  assert.ok(ts.isReturnStatement(n) && n.expression)
  return n.expression
}

function fields(node, keys) {
  assert.ok(ts.isObjectLiteralExpression(node))
  const pairs = node.properties.map(p => {
    assert.ok(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer))
    return [name(p.name), p.initializer ?? p.name]
  })
  assert.deepEqual(pairs.map(([k]) => k).sort(), keys.toSorted())
  return Object.fromEntries(pairs)
}

function guard(n) {
  assert.ok(ts.isIfStatement(n) && !n.elseStatement)
  return n.expression
}

function condition(n, leaf, dafny = false) {
  const read = part => condition(part, leaf, dafny)
  if (ts.isParenthesizedExpression(n)) return read(n.expression)
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) return (dafny ? '!(' : '(not ') + read(n.operand) + ')'
  if (ts.isBinaryExpression(n)) {
    const op = n.operatorToken.getText()
    if (op === '&&' || op === '||') return dafny ? '(' + read(n.left) + ' ' + op + ' ' + read(n.right) + ')'
      : '(' + (op === '&&' ? 'and' : 'or') + ' ' + read(n.left) + ' ' + read(n.right) + ')'
  }
  return leaf(n)
}

// Equality and startsWith only inspect UTF-16 code units. Model each unit
// by one Dafny character. Lowercase comparisons neither fold nor truncate
// the query unless the stored pattern is a legacy lowercase key.
function coverage(fn) {
  const [pattern, key] = fn.parameters.map(p => name(p.name))
  function term(n) {
    if (ts.isIdentifier(n)) {
      assert.ok(n.text === pattern || n.text === key)
      return n.text === pattern ? 'p' : 'k'
    }
    if (ts.isTemplateExpression(n)) {
      assert.equal(n.head.text, '')
      assert.equal(n.templateSpans.length, 1)
      const [part] = n.templateSpans
      assert.ok(['/', '?'].includes(part.literal.text))
      return '(' + term(part.expression) + ' + ' + JSON.stringify(part.literal.text) + ')'
    }
    if (ts.isBinaryExpression(n)) {
      assert.equal(n.operatorToken.getText(), '===')
      return '(' + term(n.left) + ' == ' + term(n.right) + ')'
    }
    if (n.kind === ts.SyntaxKind.TrueKeyword) return 'true'
    assert.ok(ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression))
    const target = name(n.expression.expression)
    const member = name(n.expression.name)
    const obj = term(n.expression.expression)
    if (member === 'toLowerCase') {
      method(n, target, member, 0)
      return obj === 'p' ? 'lowerP' : 'lowerK'
    }
    const [input] = method(n, target, member, 1)
    if (member === 'includes') {
      assert.ok(ts.isStringLiteral(input) && input.text === '?')
      return "('?' in " + obj + ')'
    }
    assert.equal(member, 'startsWith')
    return '(' + term(input) + ' <= ' + obj + ')'
  }
  const [early, query, rest] = fn.body.statements
  assert.equal(fn.body.statements.length, 3)
  const read = n => condition(n, term, true)
  const ite = (n, rest) => 'if ' + read(guard(n)) + ' then ' + read(returns(n.thenStatement)) + ' else ' + rest
  return ite(early, ite(query, read(returns(rest))))
}

function selection(fn, add) {
  const [rules, keys] = fn.parameters.map(p => name(p.name))
  const [init, loop, end] = fn.body.statements
  assert.equal(fn.body.statements.length, 3)
  assert.ok(ts.isVariableStatement(init) && (init.declarationList.flags & ts.NodeFlags.Let))
  assert.equal(init.declarationList.declarations.length, 1)
  const [variable] = init.declarationList.declarations
  const best = name(variable.name)
  assert.equal(variable.initializer.kind, ts.SyntaxKind.NullKeyword)
  assert.equal(name(returns(end)), best)
  assert.ok(ts.isForOfStatement(loop) && !loop.awaitModifier && name(loop.expression) === rules)
  assert.equal(loop.initializer.declarations.length, 1)
  const item = name(loop.initializer.declarations[0].name)
  assert.equal(new Set([rules, keys, best, item]).size, 4)
  const [skip, take] = loop.statement.statements
  assert.equal(loop.statement.statements.length, 2)
  const gate = guard(skip)
  assert.ok(ts.isContinueStatement(skip.thenStatement) && !skip.thenStatement.label)
  assert.ok(ts.isBinaryExpression(gate) && name(gate.left) === best && gate.operatorToken.getText() === '&&')
  const compare = gate.right
  assert.ok(ts.isBinaryExpression(compare))
  const op = compare.operatorToken.getText()
  assert.ok(['<', '<=', '>', '>='].includes(op))
  assert.equal(compare.left.getText(), item + '.pattern.length')
  assert.equal(compare.right.getText(), best + '.pattern.length')
  const [some] = method(guard(take), keys, 'some', 1)
  assert.ok(ts.isArrowFunction(some) && !some.modifiers?.length && some.parameters.length === 1)
  add(some)
  const [param] = some.parameters
  assert.ok(!param.dotDotDotToken && !param.initializer && name(param.name) !== item)
  const [input, key] = call(some.body, 'sourceOwnerPatternCovers', 2)
  assert.equal(input.getText(), item + '.pattern')
  assert.equal(name(key), name(param.name))
  const write = take.thenStatement
  assert.ok(ts.isExpressionStatement(write) && ts.isBinaryExpression(write.expression))
  assert.equal(write.expression.operatorToken.getText(), '=')
  assert.equal(name(write.expression.left), best)
  assert.equal(name(write.expression.right), item)
  return readFileSync(new URL('./social-identity.dfy', import.meta.url), 'utf8').replace('@SKIP@', op)
}

function resolve(fn) {
  const [ref, rules, account] = fn.parameters.map(p => name(p.name))
  assert.equal(fn.parameters[2].initializer.kind, ts.SyntaxKind.NullKeyword)
  const [combine, select, hit, miss] = fn.body.statements
  assert.equal(fn.body.statements.length, 4)
  const [keys, append] = declaration(combine)
  const [winner, choose] = declaration(select)
  const [list, lookup] = call(choose, 'matchSourceOwner', 2)
  assert.equal(name(list), rules)
  assert.ok(ts.isArrayLiteralExpression(lookup) && lookup.elements.length === 2)
  const [primary, extras] = lookup.elements
  assert.equal(call(primary, 'citedSourceKey', 1)[0].getText(), ref + '.url')
  assert.ok(ts.isSpreadElement(extras) && name(extras.expression) === keys)
  assert.equal(name(guard(hit)), winner)
  const matched = fields(returns(hit.thenStatement), ['owner', 'rule'])
  assert.equal(name(matched.rule), winner)
  assert.equal(matched.owner.getText(), winner + '.owner')
  const fallback = fields(returns(miss), ['owner', 'rule'])
  assert.equal(fallback.rule.kind, ts.SyntaxKind.NullKeyword)
  assert.ok(ts.isConditionalExpression(append) && ts.isConditionalExpression(fallback.owner))
  const original = ref + '.ownerKeys'
  const wants = condition(append.condition, n => {
    if (ts.isIdentifier(n) && n.text === account) return 'hasAccount'
    assert.ok(ts.isCallExpression(n) && !n.questionDotToken && n.expression.getText() === original + '.includes')
    assert.deepEqual(n.arguments.map(name), [account])
    return 'duplicate'
  })
  function size(group) {
    if (group.getText() === original) return 'count'
    assert.ok(ts.isArrayLiteralExpression(group) && group.elements.length === 2)
    const [before, extra] = group.elements
    assert.ok(ts.isSpreadElement(before) && before.expression.getText() === original && name(extra) === account)
    return '(+ count 1)'
  }
  const combined = '(ite ' + wants + ' ' + size(append.whenTrue) + ' ' + size(append.whenFalse) + ')'
  const { condition: test, whenTrue, whenFalse } = fallback.owner
  assert.ok(ts.isBinaryExpression(test) && test.left.getText() === keys + '.length' && ts.isNumericLiteral(test.right))
  assert.match(test.right.text, /^\d$/)
  const op = test.operatorToken.getText()
  assert.ok(['<', '<=', '>', '>='].includes(op))
  const role = n => {
    assert.ok(ts.isPropertyAccessExpression(n) && name(n.expression) === 'CitedSocialOwners')
    return JSON.stringify(CitedSocialOwners[name(n.name)])
  }
  const variables = { count: 'Int', hasAccount: 'Bool', duplicate: 'Bool' }
  return [
    { name: 'social owner lookup adds a missing channel exactly once', variables,
      actual: combined, expected: '(+ count (ite (and hasAccount (not duplicate)) 1 0))' },
    { name: 'social ownership without a covering rule', variables,
      actual: '(=> (and (>= count 0) (=> duplicate (> count 0))) (= ' +
        '(ite (' + op + ' ' + combined + ' ' + test.right.text + ') ' + role(whenTrue) + ' ' + role(whenFalse) + ')' +
        ' (ite (or hasAccount (> count 0)) "other" "unknown")))', expected: 'true' },
  ]
}

function model() {
  for (const { tree } of proofSources([{ file }])) {
    const sites = []
    const add = fn => sites.push({ file, start: fn.getStart() })
    const bindings = declarations(tree)
    function fn(id, arity) {
      assert.equal(bindings.get(id), 1, id)
      const body = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === id)
      assert.ok(!body.asteriskToken && body.modifiers?.every(m => m.kind === ts.SyntaxKind.ExportKeyword))
      assert.equal(body.parameters.length, arity)
      body.parameters.forEach((p, i) => assert.ok(!p.dotDotDotToken && (!p.initializer || id === 'resolveCitedSocialOwner' && i === 2)))
      add(body)
      return body
    }
    const claims = resolve(fn('resolveCitedSocialOwner', 3))
    const proof = selection(fn('matchSourceOwner', 2), add).replace('@COVERS@', coverage(fn('sourceOwnerPatternCovers', 2)))
    return { sites, claims, proof }
  }
}

export const socialProof = () => model().proof
export const socialSites = () => model().sites
export const socialClaims = () => model().claims
