// The numeric subset is translated separately because LemmaScript's number
// sort is an integer. Compare IEEE-754 binary64 values, including
// infinities, signed zeros, NaN and round-to-nearest, ties-to-even.
// Division is parametric in the operation on its two binary64 operands.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { RATIO_WIRE_DECIMALS, RatioUnits } from '../../packages/contracts/src/ratio-unit.ts'

export function fp(number) {
  const bytes = Buffer.alloc(8)
  bytes.writeDoubleBE(number)
  return '((_ to_fp 11 53) #x' + bytes.toString('hex') + ')'
}

const operators = new Map([
  ['>=', 'fp.geq'], ['<=', 'fp.leq'], ['>', 'fp.gt'], ['<', 'fp.lt'],
  ['===', 'fp.eq'], ['!==', 'fp.eq'],
  ['+', 'fp.add RNE'], ['-', 'fp.sub RNE'], ['*', 'fp.mul RNE'], ['/', 'divide'],
  ['&&', 'and'], ['||', 'or'],
])

function compile(tree, { name, file, constants = [], expected }) {
  const functions = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === name)
  assert.equal(functions.length, 1, file + '#' + name)
  const [fn] = functions
  assert.ok(fn.body && fn.type && !fn.asteriskToken && !fn.typeParameters)
  assert.ok(!fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
  const nullable = fn.type.getText(tree) === 'number | null'
  const variables = {}
  const bindings = new Map()
  const unitFile = file === 'packages/contracts/src/ratio-unit.ts'
  for (const arg of fn.parameters) {
    assert.ok(ts.isIdentifier(arg.name) && !arg.questionToken && !arg.initializer && !arg.dotDotDotToken)
    const key = arg.name.text
    if (unitFile && key === 'unit' && arg.type?.getText(tree) === 'RatioUnit') {
      assert.deepEqual(Object.keys(RatioUnits).sort(), ['fraction', 'percent'])
      variables.percentUnit = 'Bool'
      continue
    }
    assert.equal(arg.type?.getText(tree), 'number')
    assert.ok(!bindings.has(key))
    bindings.set(key, key)
    variables[key] = 'Float64'
  }
  for (const key of constants) {
    const [decl] = tree.statements.filter(s => ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Const))
      .flatMap(s => [...s.declarationList.declarations]).filter(d => d.name.getText(tree) === key)
    assert.ok(decl?.initializer && ts.isNumericLiteral(decl.initializer) && !bindings.has(key))
    bindings.set(key, fp(Number(decl.initializer.text)))
  }
  function expression(node) {
    if (ts.isIdentifier(node) && bindings.has(node.text)) return bindings.get(node.text)
    if (ts.isNumericLiteral(node)) return fp(Number(node.text))
    if (ts.isStringLiteral(node)) {
      assert.match(node.text, /^[a-z0-9 -]+$/i)
      return '"' + node.text + '"'
    }
    if (ts.isParenthesizedExpression(node)) return expression(node.expression)
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      return '(not ' + expression(node.operand) + ')'
    }
    if (ts.isCallExpression(node) && !node.questionDotToken) {
      const [arg, unit] = node.arguments
      const callee = node.expression.getText(tree)
      if (node.arguments.length === 1 && callee === 'Number.isInteger') {
        const n = expression(arg)
        return `(and (not (fp.isInfinite ${n})) (fp.eq ${n} (fp.roundToIntegral RTZ ${n})))`
      }
      if (node.arguments.length === 1 && callee === 'Number.isFinite') {
        const n = expression(arg)
        return `(not (or (fp.isNaN ${n}) (fp.isInfinite ${n})))`
      }
      if (node.arguments.length === 1 && callee === 'Math.round') return '(jsRound ' + expression(arg) + ')'
      if (unitFile && node.arguments.length === 1 && callee === 'Number' && ts.isCallExpression(arg)
        && ts.isPropertyAccessExpression(arg.expression) && arg.expression.name.text === 'toFixed'
        && arg.arguments.length === 1 && arg.arguments[0].getText(tree) === '6') {
        return '(fromFixed6 ' + expression(arg.expression.expression) + ')'
      }
      if (unitFile && callee === 'roundRatio' && node.arguments.length === 2 && unit.getText(tree) === 'RatioUnits.percent') {
        return '(wirePercent ' + expression(arg) + ')'
      }
    }
    if (unitFile && variables.percentUnit && node.getText(tree) === '10 ** RATIO_WIRE_DECIMALS[unit]') {
      return `(ite percentUnit ${fp(10 ** RATIO_WIRE_DECIMALS.percent)} ${fp(10 ** RATIO_WIRE_DECIMALS.fraction)})`
    }
    if (ts.isConditionalExpression(node)) {
      return `(ite ${expression(node.condition)} ${expression(node.whenTrue)} ${expression(node.whenFalse)})`
    }
    if (ts.isBinaryExpression(node)) {
      const token = node.operatorToken.getText(tree)
      const operation = operators.get(token)
      assert.ok(operation, token)
      const result = `(${operation} ${expression(node.left)} ${expression(node.right)})`
      return token === '!==' ? '(not ' + result + ')' : result
    }
    throw new Error('Unsupported floating-point expression ' + node.getText(tree))
  }

  function returned(node) {
    if (!nullable) return expression(node)
    if (node.kind === ts.SyntaxKind.NullKeyword) return 'none'
    if (ts.isConditionalExpression(node)) {
      return `(ite ${expression(node.condition)} ${returned(node.whenTrue)} ${returned(node.whenFalse)})`
    }
    return '(some ' + expression(node) + ')'
  }
  const statements = [...fn.body.statements]
  function block(i) {
    const stmt = statements[i]
    assert.ok(stmt, 'Missing return from ' + name)
    if (ts.isReturnStatement(stmt)) {
      assert.equal(statements.length, i + 1)
      return returned(stmt.expression)
    }
    if (ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isReturnStatement(stmt.thenStatement)) {
      return `(ite ${expression(stmt.expression)} ${returned(stmt.thenStatement.expression)} ${block(i + 1)})`
    }
    if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Const)) {
      for (const decl of stmt.declarationList.declarations) {
        assert.ok(ts.isIdentifier(decl.name) && !bindings.has(decl.name.text))
        bindings.set(decl.name.text, expression(decl.initializer))
      }
      return block(i + 1)
    }
    throw new Error('Unsupported floating-point statement ' + stmt.getText(tree))
  }
  return { name: file + '#' + name, variables, actual: block(0), expected, nullable }
}

export function translateFloats(rules) {
  const claims = []
  for (const { tree, rule } of proofSources(rules)) {
    try {
      claims.push(compile(tree, rule))
    } catch (cause) {
      throw new Error('Cannot translate ' + rule.file + '#' + rule.name, { cause })
    }
  }
  return claims
}
