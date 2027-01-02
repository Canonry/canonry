// Lower the Set fold, tagged return values, equality and monthly comparison
// together so a change to the classifier also reaches the continuity proof.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { binary, call, declaration, declarations, method, name } from './syntax.mjs'

const classify = 'classifyModelEvidence'
export const modelEvidenceRules = [classify, 'modelEvidenceStatesEqual', 'compareModelContinuity']
  .map(name => ({ file: 'packages/api-routes/src/model-evidence.ts', name }))
export const modelEvidenceLemmas = [
  'ModelOrder', 'EvidenceCollection', 'ModelClassification', 'ModelStateEquality', 'ModelContinuity',
]

function parameters(fn, count) {
  assert.ok(!fn.asteriskToken && fn.parameters.length === count)
  const ids = fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken && !p.questionToken)
    return name(p.name)
  })
  assert.equal(new Set(ids).size, count)
  return ids
}

function properties(node) {
  assert.ok(ts.isObjectLiteralExpression(node))
  const fields = new Map()
  for (const p of node.properties) {
    const key = name(p.name)
    assert.ok(!fields.has(key))
    assert.ok(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer))
    fields.set(key, p.initializer ?? p.name)
  }
  return fields
}

function returned(stmt, lower) {
  if (ts.isBlock(stmt)) {
    assert.equal(stmt.statements.length, 1)
    return returned(stmt.statements[0], lower)
  }
  assert.ok(ts.isReturnStatement(stmt))
  return lower(stmt.expression)
}

function choice(stmts, condition, result) {
  const last = stmts.pop()
  return stmts.map(stmt => {
    assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement)
    return 'if ' + condition(stmt.expression) + ' then ' + returned(stmt.thenStatement, result) + ' else\n  '
  }).join('') + returned(last, result)
}

function bool(node) {
  assert.ok(node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword)
  return String(node.kind === ts.SyntaxKind.TrueKeyword)
}

function fold(fn) {
  const [input] = parameters(fn, 1)
  const [init, missing, loop, sort, ...branches] = fn.body.statements
  const [models, empty] = declaration(init)
  assert.ok(ts.isNewExpression(empty) && name(empty.expression) === 'Set' && empty.arguments.length === 0)
  assert.ok(ts.isVariableStatement(missing) && (missing.declarationList.flags & ts.NodeFlags.Let))
  assert.equal(missing.declarationList.declarations.length, 1)
  const [flag] = missing.declarationList.declarations
  const unknown = name(flag.name)
  assert.ok(ts.isForOfStatement(loop) && !loop.awaitModifier && name(loop.expression) === input)
  assert.ok(ts.isVariableDeclarationList(loop.initializer) && (loop.initializer.flags & ts.NodeFlags.Const))
  assert.equal(loop.initializer.declarations.length, 1)
  const [binding] = loop.initializer.declarations
  assert.ok(!binding.initializer && ts.isBlock(loop.statement) && loop.statement.statements.length === 2)
  const [read, branch] = loop.statement.statements
  const [id, trim] = declaration(read)
  assert.ok(ts.isCallExpression(trim) && !trim.questionDotToken && trim.arguments.length === 0)
  assert.ok(ts.isPropertyAccessExpression(trim.expression) && trim.expression.questionDotToken)
  assert.equal(name(trim.expression.expression), name(binding.name))
  assert.equal(name(trim.expression.name), 'trim')
  assert.ok(ts.isIfStatement(branch) && name(branch.expression) === id)

  function update(block) {
    assert.ok(ts.isBlock(block) && block.statements.length === 1 && ts.isExpressionStatement(block.statements[0]))
    const action = block.statements[0].expression
    if (ts.isBinaryExpression(action)) {
      assert.ok(action.operatorToken.kind === ts.SyntaxKind.EqualsToken && name(action.left) === unknown)
      return '(prev.0, ' + bool(action.right) + ')'
    }
    assert.equal(name(method(action, models, 'add', 1)[0]), id)
    return '(prev.0 + {rank}, prev.1)'
  }

  const [known, ordered] = declaration(sort)
  assert.equal(new Set([input, models, unknown, name(binding.name), id, known, 'Set']).size, 7)
  assert.ok(ts.isCallExpression(ordered) && !ordered.questionDotToken && ordered.arguments.length === 0)
  const access = ordered.expression
  assert.ok(ts.isPropertyAccessExpression(access) && !access.questionDotToken && name(access.name) === 'sort')
  assert.ok(ts.isArrayLiteralExpression(access.expression) && access.expression.elements.length === 1)
  const [spread] = access.expression.elements
  assert.ok(ts.isSpreadElement(spread) && name(spread.expression) === models)

  function guard(node) {
    if (ts.isBinaryExpression(node)) return binary(node, guard)
    if (ts.isNumericLiteral(node) && ['0', '1'].includes(node.text)) return node.text
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return '!(' + guard(node.operand) + ')'
    if (ts.isIdentifier(node) && name(node) === unknown) return 'collected.1'
    assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken && name(node.expression) === known)
    assert.equal(name(node.name), 'length')
    return '|ids|'
  }
  function result(node) {
    const fields = properties(node)
    const status = fields.get('status')
    assert.ok(ts.isStringLiteral(status))
    if (status.text === 'unknown' && fields.size === 1) return 'UnknownEvidence'
    if (status.text === 'known' && fields.size === 2) {
      const n = fields.get('model')
      const item = ts.isNonNullExpression(n) ? n.expression : n
      assert.ok(ts.isElementAccessExpression(item) && !item.questionDotToken && name(item.expression) === known)
      assert.ok(ts.isNumericLiteral(item.argumentExpression) && item.argumentExpression.text === '0')
      return 'KnownEvidence(ids[0])'
    }
    assert.ok(status.text === 'mixed' && fields.size === 3 && name(fields.get('models')) === known)
    const flag = fields.get('includesUnknown')
    return 'MixedEvidence(ids, ' + (ts.isIdentifier(flag) ? guard(flag) : bool(flag)) + ')'
  }
  return `
ghost function EvidenceFold(xs: seq<nat>): (set<nat>, bool)
  decreases |xs|
{
  if |xs| == 0 then ({}, ${bool(flag.initializer)}) else
  var prev := EvidenceFold(xs[..|xs|-1]);
  var rank := xs[|xs|-1];
  if rank != 0 then ${update(branch.thenStatement)} else ${update(branch.elseStatement)}
}

ghost function ClassifyEvidence(xs: seq<nat>): EvidenceState {
  var collected := EvidenceFold(xs);
  var ids := OrderedModels(collected.0);
  ${choice(branches, guard, result)}
}
`
}

function expression(states, functions = new Map()) {
  function state(node) {
    const key = states.get(name(node))
    assert.ok(key)
    return key
  }
  function models(node) {
    assert.ok(ts.isPropertyAccessExpression(node) && name(node.name) === 'models')
    return lower(node)
  }
  function lower(node) {
    if (ts.isParenthesizedExpression(node)) return lower(node.expression)
    if (ts.isBinaryExpression(node)) {
      // Dafny compares sequences structurally. A JS === on two arrays
      // would instead compare references. Only lower scalar comparisons.
      if (['===', '!=='].includes(node.operatorToken.getText())) {
        for (const term of [node.left, node.right]) {
          assert.ok(ts.isStringLiteral(term) || (ts.isPropertyAccessExpression(term)
            && ['status', 'model', 'length', 'includesUnknown'].includes(name(term.name))))
        }
      }
      return binary(node, lower)
    }
    if (ts.isStringLiteral(node)) {
      assert.match(node.text, /^[a-z-]+$/)
      return JSON.stringify(node.text)
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
      const field = name(node.name)
      if (field === 'length') return '|' + models(node.expression) + '|'
      const owner = state(node.expression)
      if (field === 'status') return 'EvidenceStatus(' + owner + ')'
      assert.ok(['model', 'models', 'includesUnknown'].includes(field))
      return owner + '.' + field
    }
    if (ts.isConditionalExpression(node)) {
      return '(if ' + lower(node.condition) + ' then ' + lower(node.whenTrue) + ' else ' + lower(node.whenFalse) + ')'
    }
    if (ts.isArrayLiteralExpression(node)) return '[' + node.elements.map(lower).join(', ') + ']'
    if (ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === 1) {
      const [arg] = node.arguments
      if (ts.isIdentifier(node.expression)) {
        const fn = functions.get(name(node.expression))
        assert.ok(fn)
        return fn + '(' + state(arg) + ')'
      }
      const access = node.expression
      assert.ok(ts.isPropertyAccessExpression(access) && !access.questionDotToken && name(access.name) === 'every')
      assert.ok(ts.isArrowFunction(arg) && !arg.modifiers?.length)
      const [value, index] = parameters(arg, 2)
      assert.ok(!states.has(value) && !states.has(index))
      const ids = models(access.expression)
      const test = binary(arg.body, n => {
        if (ts.isIdentifier(n) && name(n) === value) return ids + '[i]'
        assert.ok(ts.isElementAccessExpression(n) && !n.questionDotToken && name(n.argumentExpression) === index)
        return models(n.expression) + '[i]'
      })
      return '(forall i | 0 <= i < |' + ids + '| :: ' + test + ')'
    }
    return bool(node)
  }
  return lower
}

function equality(fn) {
  const [a, b] = parameters(fn, 2)
  const lower = expression(new Map([[a, 'a'], [b, 'b']]))
  return `
ghost function SameEvidence(a: EvidenceState, b: EvidenceState): bool {
  ${choice([...fn.body.statements], lower, lower)}
}
`
}

function continuity(fn) {
  const [from, to] = parameters(fn, 2)
  assert.equal(fn.body.statements.length, 5)
  const [left, right, ids, unknown, output] = fn.body.statements
  const [a, first] = declaration(left)
  const [b, second] = declaration(right)
  assert.deepEqual([first, second].map(n => name(call(n, classify, 1)[0])), [from, to])
  const [idFn, list] = declaration(ids)
  const [unknownFn, absent] = declaration(unknown)
  assert.equal(new Set([from, to, a, b, idFn, unknownFn, classify]).size, 7)
  function helper(arrow) {
    assert.ok(ts.isArrowFunction(arrow) && !arrow.modifiers?.length)
    const [arg] = parameters(arrow, 1)
    return expression(new Map([[arg, 'e']]))(arrow.body)
  }
  const lower = expression(new Map([[a, 'a'], [b, 'b']]), new Map([[idFn, 'EvidenceIds'], [unknownFn, 'EvidenceMissing']]))
  const fields = returned(output, properties)
  assert.equal(fields.size, 3)
  return `
ghost function EvidenceIds(e: EvidenceState): seq<nat> { ${helper(list)} }
ghost function EvidenceMissing(e: EvidenceState): bool { ${helper(absent)} }

ghost function CompareEvidence(xs: seq<nat>, ys: seq<nat>): ModelComparison {
  var a := ClassifyEvidence(xs);
  var b := ClassifyEvidence(ys);
  ModelComparison(${['status', 'fromModels', 'toModels'].map(k => lower(fields.get(k))).join(', ')})
}
`
}

export function modelEvidenceProof() {
  let code = ''
  const generators = [fold, equality, continuity]
  for (const { tree, rule } of proofSources(modelEvidenceRules)) {
    assert.ok(!declarations(tree).has('Set'))
    assert.equal(declarations(tree).get(classify), 1)
    if (rule.name === classify) {
      assert.ok(tree.statements.some(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === '@canonry/canonry-contracts'
        && s.importClause?.namedBindings?.elements?.some(p => !p.propertyName && name(p.name) === 'ModelEvidenceState')))
      const value = tree.statements.find(s => ts.isTypeAliasDeclaration(s) && name(s.name) === 'ModelEvidenceValue')
      assert.ok(ts.isUnionTypeNode(value.type) && value.type.types.length === 3)
      const types = value.type.types.map(t => ts.isLiteralTypeNode(t) ? t.literal.kind : t.kind)
      assert.deepEqual(new Set(types), new Set([ts.SyntaxKind.StringKeyword, ts.SyntaxKind.NullKeyword, ts.SyntaxKind.UndefinedKeyword]))
    }
    const matches = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === rule.name)
    assert.equal(matches.length, 1)
    const [fn] = matches
    assert.ok(!fn.asteriskToken && fn.modifiers?.length === 1 && fn.modifiers[0].kind === ts.SyntaxKind.ExportKeyword)
    for (const { type } of fn.parameters) {
      assert.ok(ts.isTypeReferenceNode(type))
      if (rule.name === 'modelEvidenceStatesEqual') {
        assert.equal(name(type.typeName), 'ModelEvidenceState')
      } else {
        assert.ok(name(type.typeName) === 'Iterable' && type.typeArguments.length === 1)
        const [input] = type.typeArguments
        assert.ok(ts.isTypeReferenceNode(input) && name(input.typeName) === 'ModelEvidenceValue')
      }
    }
    code += generators.shift()(fn)
  }
  return code + readFileSync(new URL('./model-evidence.dfy', import.meta.url), 'utf8')
}
