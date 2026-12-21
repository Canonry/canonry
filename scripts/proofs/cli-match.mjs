// Bind both stages of command lookup, including callbacks. The lexical-order
// pass registers the comparator separately but does not specify its direction.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { call, declarations, name } from './syntax.mjs'

const file = 'packages/canonry/src/cli-dispatch.ts'
export const cliMatchLemmas = ['CliPrefix', 'CliComparePaths', 'CliFirstMatch', 'CliLongestPath']

function params(fn, count) {
  assert.equal(fn.parameters.length, count)
  const ids = fn.parameters.map(p => {
    assert.ok(!p.dotDotDotToken && !p.initializer)
    return name(p.name)
  })
  assert.equal(new Set(ids).size, count)
  return ids
}

function returned(stmt) {
  assert.ok(ts.isReturnStatement(stmt) && stmt.expression)
  return stmt.expression
}

function operation(expr, symbols, operands) {
  assert.ok(ts.isBinaryExpression(expr))
  const op = expr.operatorToken.getText()
  assert.ok(symbols.includes(op))
  function term(node) {
    const value = operands.get(node.getText())
    assert.ok(value, node.getText())
    return value
  }
  const symbol = op === '===' ? '==' : op === '!==' ? '!=' : op
  return term(expr.left) + ' ' + symbol + ' ' + term(expr.right)
}

function extract() {
  for (const { tree } of proofSources([{ file }])) {
    const sites = []
    function bind(id, size) {
      assert.equal(declarations(tree).get(id), 1)
      const fn = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === id)
      assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
      assert.equal(fn.body.statements.length, size)
      sites.push({ file, start: fn.getStart() })
      return [...params(fn, 2), ...fn.body.statements]
    }
    function callback(expr, op, count) {
      assert.ok(ts.isCallExpression(expr) && !expr.questionDotToken && expr.arguments.length === 1)
      assert.ok(ts.isPropertyAccessExpression(expr.expression) && !expr.expression.questionDotToken)
      assert.equal(name(expr.expression.name), op)
      const [fn] = expr.arguments
      assert.ok(ts.isArrowFunction(fn) && !fn.modifiers?.length)
      if (op !== 'sort') sites.push({ file, start: fn.getStart() })
      return [expr.expression.expression, fn.body, ...params(fn, count)]
    }

    const [args, path, guard, check] = bind('matchesPath', 2)
    assert.ok(ts.isIfStatement(guard) && !guard.elseStatement)
    assert.equal(returned(guard.thenStatement).kind, ts.SyntaxKind.FalseKeyword)
    const short = operation(guard.expression, ['<', '<=', '>', '>='], new Map([
      [args + '.length', '|argv|'], [path + '.length', '|path|'],
    ]))
    const [source, equal, segment, index] = callback(returned(check), 'every', 2)
    assert.equal(name(source), path)
    assert.ok(![segment, index].includes(args))
    const test = operation(equal, ['===', '!=='], new Map([
      [args + '[' + index + ']', 'argv[i]'], [segment, 'path[i]'],
    ]))

    const [argv, specs, result] = bind('findCommandSpec', 1)
    const [sort, predicate, candidate] = callback(returned(result), 'find', 1)
    assert.ok(![argv, candidate, specs].includes('matchesPath') && candidate !== argv)
    const [input, key] = call(predicate, 'matchesPath', 2)
    assert.equal(name(input), argv)
    assert.equal(key.getText(), candidate + '.path')
    const [copy, cmp, a, b] = callback(sort, 'sort', 2)
    assert.ok(ts.isArrayLiteralExpression(copy) && copy.elements.length === 1 && ts.isSpreadElement(copy.elements[0]))
    assert.equal(name(copy.elements[0].expression), specs)
    const difference = operation(cmp, ['-'], new Map([
      [a + '.path.length', '|a|'], [b + '.path.length', '|b|'],
    ]))
    const proof = readFileSync(new URL('./cli-match.dfy', import.meta.url), 'utf8')
      .replace('@SHORT@', short).replace('@TEST@', test).replace('@COMPARE@', difference)
    return { proof, sites }
  }
}

export function cliMatchProof() { return extract().proof }
export function cliMatchSites() { return extract().sites }
