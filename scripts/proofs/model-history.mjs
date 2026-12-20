// Lower the typed Array.map callback in evaluation order. Locations coalesce
// null and omitted values, but model fields retain both for strict equality.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'

function id(node) {
  assert.ok(ts.isIdentifier(node))
  return node.text
}

function parameter(fn) {
  assert.ok(!fn.asteriskToken && ts.isBlock(fn.body) && fn.parameters.length === 1)
  const [input] = fn.parameters
  assert.ok(!input.initializer && !input.questionToken && !ts.isRestParameter(input))
  return id(input.name)
}

function declaration(node) {
  assert.ok(ts.isVariableStatement(node) && (node.declarationList.flags & ts.NodeFlags.Const))
  assert.equal(node.declarationList.declarations.length, 1)
  const [binding] = node.declarationList.declarations
  return [id(binding.name), binding.initializer]
}

function member(node, owner) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken && id(node.expression) === owner)
  return id(node.name)
}

function call(node, owner, method, count) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === count)
  assert.equal(member(node.expression, owner), method)
  return [...node.arguments]
}

function production(tree) {
  const matches = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === 'changedModels')
  assert.equal(matches.length, 1)
  const [fn] = matches
  assert.ok(fn.modifiers?.length === 1 && fn.modifiers[0].kind === ts.SyntaxKind.ExportKeyword)
  function visit(node) {
    // A local or imported Map could have different lookup/write semantics.
    if (ts.isIdentifier(node) && node.text === 'Map') {
      assert.ok(ts.isNewExpression(node.parent) && node.parent.expression === node || ts.isTypeReferenceNode(node.parent))
    }
    node.forEachChild(visit)
  }
  visit(tree)
  const input = fn.parameters[0].type
  assert.ok(ts.isTypeOperatorNode(input) && input.operator === ts.SyntaxKind.ReadonlyKeyword && ts.isArrayTypeNode(input.type))
  const row = input.type.elementType
  assert.ok(ts.isTypeLiteralNode(row))
  assert.deepEqual(row.members.map(m => id(m.name)).sort(), ['location', 'model', 'runId'])
  for (const m of row.members) {
    assert.ok(ts.isPropertySignatureDeclaration(m))
    if (id(m.name) === 'runId') {
      assert.ok(!m.postfixToken && m.type.kind === ts.SyntaxKind.StringKeyword)
    } else {
      assert.equal(m.postfixToken?.kind, ts.SyntaxKind.QuestionToken)
      assert.ok(ts.isUnionTypeNode(m.type) && m.type.types.length === 2)
      assert.ok(m.type.types.some(t => t.kind === ts.SyntaxKind.StringKeyword))
      assert.ok(m.type.types.some(t => ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword))
    }
  }
  return fn
}

function fold(fn) {
  const history = parameter(fn)
  assert.equal(fn.body.statements.length, 2)
  const [init, result] = fn.body.statements
  const [slots, empty] = declaration(init)
  assert.ok(ts.isNewExpression(empty) && id(empty.expression) === 'Map' && empty.arguments?.length === 0)
  assert.ok(ts.isReturnStatement(result))
  const [callback] = call(result.expression, history, 'map', 1)
  assert.ok(ts.isArrowFunction(callback) && !callback.modifiers?.length)
  const point = parameter(callback)
  assert.equal(callback.body.statements.length, 4)
  const [group, read, write, output] = callback.body.statements
  const [key, location] = declaration(group)
  assert.ok(ts.isBinaryExpression(location) && location.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  assert.equal(location.right.kind, ts.SyntaxKind.NullKeyword)
  const partition = member(location.left, point)
  assert.equal(partition, 'location')
  const [prior, lookup] = declaration(read)
  assert.equal(new Set([history, slots, point, key, prior]).size, 5)
  assert.equal(id(call(lookup, slots, 'get', 1)[0]), key)
  assert.ok(ts.isExpressionStatement(write))
  assert.deepEqual(call(write.expression, slots, 'set', 2).map(id), [key, point])
  assert.ok(ts.isReturnStatement(output) && ts.isConditionalExpression(output.expression))

  function value(node) {
    if (node.kind === ts.SyntaxKind.NullKeyword) return 'NullModel'
    assert.ok(ts.isPropertyAccessExpression(node))
    const owner = id(node.expression)
    const field = id(node.name)
    assert.ok(owner === point || owner === prior)
    assert.ok(field === 'runId' || field === 'model')
    if (node.questionDotToken) {
      assert.ok(owner === prior && field === 'model')
      return '(if prior.Some? then prior.value.model else OmittedModel)'
    }
    return (owner === point ? 'point.' : 'prior.value.') + field
  }

  function guard(node) {
    if (ts.isParenthesizedExpression(node)) return guard(node.expression)
    if (!ts.isBinaryExpression(node)) return 'NonemptyModel(' + value(node) + ')'
    const op = { '&&': '&&', '||': '||', '===': '==', '!==': '!=' }[node.operatorToken.getText()]
    assert.ok(op)
    const operand = op === '&&' || op === '||' ? guard : value
    return '(' + operand(node.left) + ' ' + op + ' ' + operand(node.right) + ')'
  }

  const choice = output.expression
  return `
ghost function ChangedModels(xs: seq<ModelObservation>): ModelHistory
  decreases |xs|
{
  if |xs| == 0 then ModelHistory(map[], []) else
  var before := ChangedModels(xs[..|xs|-1]);
  var point := xs[|xs|-1];
  var key := point.${partition};
  var prior := if key in before.slots then Some(before.slots[key]) else None;
  var slots := before.slots[key := point];
  var change := if ${guard(choice.condition)} then ${value(choice.whenTrue)} else ${value(choice.whenFalse)};
  ModelHistory(slots, before.changes + [change])
}
`
}

export function modelHistoryProof() {
  for (const { tree } of proofSources([{ file: 'packages/contracts/src/models.ts' }])) {
    return fold(production(tree)) + readFileSync(new URL('./model-history.dfy', import.meta.url), 'utf8')
  }
  throw new Error('Missing changedModels source')
}
