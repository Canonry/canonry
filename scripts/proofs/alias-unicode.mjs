// Whole label matches and multi-word coverage precede this branch. Model
// the abbreviation fallback for arbitrary results of those earlier checks.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, method, name } from './syntax.mjs'

const file = 'packages/contracts/src/competitor-auto-aliases.ts'
export const unicodeLemmas = ['AliasDropHead', 'AliasCursor', 'AliasOpening']

function guard(step, truth) {
  assert.ok(ts.isIfStatement(step) && !step.elseStatement && ts.isReturnStatement(step.thenStatement))
  assert.equal(step.thenStatement.expression.getText(), String(truth))
  return step.expression
}

// Bind the recurrence to the exact cursor unit, iteration and termination.
function cursor(body) {
  assert.equal(body.length, 3)
  const [zero, loop, end] = body
  assert.ok(ts.isVariableStatement(zero) && zero.declarationList.flags & ts.NodeFlags.Let)
  assert.equal(zero.declarationList.declarations.length, 1)
  const [initial] = zero.declarationList.declarations
  assert.equal(name(initial.name), 'at')
  assert.equal(initial.initializer.getText(), '0')
  assert.ok(ts.isForOfStatement(loop) && !loop.awaitModifier && ts.isBlock(loop.statement))
  assert.ok(ts.isVariableDeclarationList(loop.initializer) && loop.initializer.flags & ts.NodeFlags.Const)
  assert.equal(loop.initializer.declarations.length, 1)
  assert.equal(name(loop.initializer.declarations[0].name), 'char')
  assert.equal(name(loop.expression), 'haystack')
  assert.equal(loop.statement.statements.length, 2)
  const [step, done] = loop.statement.statements
  assert.ok(ts.isIfStatement(step) && !step.elseStatement && ts.isExpressionStatement(step.thenStatement))
  assert.deepEqual(method(step.expression, 'needle', 'startsWith', 2).map(name), ['char', 'at'])
  const update = step.thenStatement.expression
  assert.ok(ts.isBinaryExpression(update) && update.operatorToken.getText() === '+=')
  assert.equal(name(update.left), 'at')
  assert.equal(update.right.getText(), 'char.length')
  assert.ok(ts.isReturnStatement(end))
  for (const [condition, lhs, rhs] of [[guard(done, true), 'at', 'needle.length'], [end.expression, 'needle.length', '0']]) {
    assert.ok(ts.isBinaryExpression(condition) && condition.operatorToken.getText() === '===')
    assert.equal(condition.left.getText(), lhs)
    assert.equal(condition.right.getText(), rhs)
  }
}

function abbreviation(body) {
  const [multi, core, prefix, fail, pass, first, result] = body.slice(-7)
  assert.equal(guard(multi, false).getText(), '!multiWord')
  const [key, stripped] = declaration(core)
  assert.equal(key, 'core')
  assert.equal(name(call(stripped, 'withoutLegalSuffix', 1)[0]), 'nameKey')
  const [head, slice] = declaration(prefix)
  assert.equal(head, 'prefix')
  assert.ok(ts.isCallExpression(slice) && slice.arguments.length === 2 && !slice.questionDotToken)
  assert.ok(ts.isPropertyAccessExpression(slice.expression) && !slice.expression.questionDotToken)
  assert.equal(name(slice.expression.name), 'slice')
  const points = slice.expression.expression
  assert.ok(ts.isArrayLiteralExpression(points) && points.elements.length === 1 && ts.isSpreadElement(points.elements[0]))
  assert.equal(name(points.elements[0].expression), 'core')
  assert.equal(slice.arguments[0].getText(), '0')
  assert.ok(ts.isNumericLiteral(slice.arguments[1]))
  const [word, init] = declaration(first)
  assert.equal(word, 'firstWord')
  assert.equal(call(init, 'brandKeyFromText', 1)[0].getText(), "name.trim().split(/\\s+/)[0] ?? ''")
  assert.ok(ts.isReturnStatement(result))
  const names = new Map([
    ['prefix.length', '|opening|'], ['brandKeyLength(firstWord)', '|first|'],
    ['isSubsequence(core, labelKey)', 'AliasWalk(core, hostKey, 0, AliasUnits(core))'],
    ["labelKey.startsWith(prefix.join(''))", '(opening <= hostKey)'],
    ['labelKey.startsWith(firstWord)', '(first <= hostKey)'],
  ])
  function lower(n) {
    if (ts.isNumericLiteral(n)) return n.text
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) return '!' + lower(n.operand)
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.getText()
      assert.ok(['<', '>=', '||', '&&'].includes(op))
      return '(' + lower(n.left) + ' ' + op + ' ' + lower(n.right) + ')'
    }
    const value = names.get(n.getText())
    assert.ok(value, n.getText())
    return value
  }
  const decision = 'multi && !' + lower(guard(fail, false)) + ' && (' + lower(guard(pass, true)) + ' || ' + lower(result.expression) + ')'
  return readFileSync(new URL('./alias-unicode.dfy', import.meta.url), 'utf8')
    .replaceAll('@SLICE@', slice.arguments[1].text).replace('@DECISION@', decision)
}

function extract() {
  for (const { tree } of proofSources([{ file }])) {
    const sites = []
    function bind(id, args) {
      assert.equal(declarations(tree).get(id), 1, id)
      const fn = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === id)
      assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
      assert.deepEqual([...fn.parameters].map(p => {
        assert.ok(!p.initializer && !p.dotDotDotToken)
        return name(p.name)
      }), args)
      sites.push({ file, start: fn.getStart() })
      return [...fn.body.statements]
    }
    imported(tree, './brand-matching.js', 'brandKeyLength', 'brandKeyFromText')
    cursor(bind('isSubsequence', ['needle', 'haystack']))
    const proof = abbreviation(bind('hasDomainLabelAffinity', ['name', 'domain', 'identityLabelKeys']))
    return { proof, sites }
  }
}

export function unicodeProof() { return extract().proof }
export function unicodeSites() { return extract().sites }
