// Shared fail-closed syntax for lowered loops.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'

export function name(node) {
  assert.ok(ts.isIdentifier(node))
  return node.text
}

export function call(node, callee, arity) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken)
  assert.equal(node.arguments.length, arity)
  assert.equal(name(node.expression), callee)
  return [...node.arguments]
}

export function method(node, owner, member, arity) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken)
  assert.ok(ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken)
  assert.equal(name(node.expression.expression), owner)
  assert.equal(name(node.expression.name), member)
  assert.equal(node.arguments.length, arity)
  return [...node.arguments]
}

export function declaration(node) {
  assert.ok(ts.isVariableStatement(node) && (node.declarationList.flags & ts.NodeFlags.Const))
  assert.equal(node.declarationList.declarations.length, 1)
  const [decl] = node.declarationList.declarations
  return [name(decl.name), decl.initializer]
}

export function binary(node, expression) {
  assert.ok(ts.isBinaryExpression(node))
  const op = { '!==': '!=', '===': '==', '&&': '&&', '||': '||' }[node.operatorToken.getText()]
  assert.ok(op)
  return '(' + expression(node.left) + ' ' + op + ' ' + expression(node.right) + ')'
}
