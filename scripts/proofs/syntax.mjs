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

// The symbols supplied by the contracts package or module-level constants
// must actually be the ones in scope, including inside anonymous callbacks.
const bindings = new WeakMap()
export function declarations(tree) {
  if (bindings.has(tree)) return bindings.get(tree)
  const names = new Map()
  function visit(node) {
    if (node.name && ts.isIdentifier(node.name)
      && (ts.isBindingElement(node) || ts.isVariableDeclaration(node) || ts.isParameterDeclaration(node)
        || ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node)
        || ts.isClassExpression(node) || ts.isEnumDeclaration(node) || ts.isImportSpecifier(node)
        || ts.isImportClause(node) || ts.isNamespaceImport(node) || ts.isImportEqualsDeclaration(node))) {
      const key = name(node.name)
      names.set(key, (names.get(key) ?? 0) + 1)
    }
    node.forEachChild(visit)
  }
  visit(tree)
  bindings.set(tree, names)
  return names
}

export function imported(tree, from, ...ids) {
  for (const id of ids) {
    assert.equal(declarations(tree).get(id), 1, id)
    assert.ok(tree.statements.some(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === from
      && !s.importClause.isTypeOnly && s.importClause.namedBindings?.elements?.some(p =>
        !p.propertyName && !p.isTypeOnly && p.name.text === id)), id)
  }
}
