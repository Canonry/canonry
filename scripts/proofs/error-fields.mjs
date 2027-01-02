import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { name } from './syntax.mjs'

export function member(node) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.expression.kind === ts.SyntaxKind.ThisKeyword)
  return name(node.name)
}

// Error subclasses expose data directly to transports. Reject getters,
// initializers, repeated writes and unrelated side effects. Assignment
// order does not matter for direct projections of constructor inputs.
export function errorMethods(cls) {
  const [base] = cls.heritageClauses
  assert.ok(base.token === ts.SyntaxKind.ExtendsKeyword && name(base.types[0].expression) === 'Error')
  const methods = cls.members.filter(m => {
    if (!ts.isPropertyDeclaration(m)) return true
    assert.ok(!m.initializer && ts.isIdentifier(m.name))
    return false
  })
  return methods
}

export function errorFields(ctor, project) {
  const [init, ...writes] = ctor.body.statements
  assert.ok(ts.isExpressionStatement(init) && ts.isCallExpression(init.expression))
  assert.equal(init.expression.expression.kind, ts.SyntaxKind.SuperKeyword)
  assert.equal(init.expression.arguments.length, 1)
  const fields = { message: project(init.expression.arguments[0]) }
  for (const stmt of writes) {
    assert.ok(ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression))
    const { left, operatorToken, right } = stmt.expression
    assert.equal(operatorToken.kind, ts.SyntaxKind.EqualsToken)
    const key = member(left)
    assert.ok(!Object.hasOwn(fields, key) && key !== '__proto__')
    fields[key] = project(right)
  }
  return fields
}
