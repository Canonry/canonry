// Project a sweep onto any one normalized, nonempty provider. The roster
// is sorted and unique, filtering preserves order, and each loop iteration
// writes only that provider's key. Trust native Set, array, trim and en
// lowercase semantics on ordinary data. Membership and existence bits are
// unrestricted, so no bound on the number of providers or slots is needed.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { ProviderDispatchModes } from '../../packages/contracts/src/provider-batch.ts'
import { RunTriggers } from '../../packages/contracts/src/run.ts'
import { ProviderBatchIneligibilityReasons } from '../../packages/contracts/src/run-dispatch.ts'
import { proofSources } from './sources.mjs'
import { declaration, declarations, method, name } from './syntax.mjs'

export const dispatchRules = [{ file: 'packages/contracts/src/run-dispatch.ts', name: 'resolveRunDispatchModes' }]

function body(tree, id, parameter) {
  assert.equal(declarations(tree).get(id), 1)
  const fn = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name.text === id)
  assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
  assert.equal(fn.parameters.length, 1)
  const [arg] = fn.parameters
  assert.ok(!arg.initializer && !arg.dotDotDotToken && name(arg.name) === parameter)
  return fn.body.statements
}

function binding(statement, key) {
  const [id, expr] = declaration(statement)
  assert.equal(id, key)
  return expr
}

function constant(node, owner) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  const enums = { ProviderDispatchModes, RunTriggers, ProviderBatchIneligibilityReasons }
  assert.equal(name(node.expression), owner)
  const key = name(node.name)
  assert.ok(Object.hasOwn(enums[owner], key))
  const value = enums[owner][key]
  assert.match(value, /^[a-z_-]+$/)
  if (owner === 'ProviderBatchIneligibilityReasons') assert.notEqual(value, 'batch')
  return '"' + value + '"'
}

function predicate(n, fields) {
  if (ts.isParenthesizedExpression(n)) return predicate(n.expression, fields)
  if (Object.hasOwn(fields, n.getText())) return fields[n.getText()]
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken)
    return '(not ' + predicate(n.operand, fields) + ')'
  assert.ok(ts.isBinaryExpression(n), n.getText())
  const op = n.operatorToken.getText()
  if (op === '&&' || op === '||')
    return '(' + (op === '&&' ? 'and' : 'or') + ' ' + predicate(n.left, fields) + ' ' + predicate(n.right, fields) + ')'
  assert.ok(op === '===' || op === '!==')
  const input = { 'input.requestedMode': ['mode', 'ProviderDispatchModes'], 'input.trigger': ['trigger', 'RunTriggers'] }
  assert.ok(Object.hasOwn(input, n.left.getText()))
  const [symbol, owner] = input[n.left.getText()]
  return '(' + (op === '===' ? '=' : 'distinct') + ' ' + symbol + ' ' + constant(n.right, owner) + ')'
}

function reduction(call, operation, callback) {
  assert.ok(ts.isCallExpression(call) && !call.questionDotToken && call.arguments.length === 1)
  assert.ok(ts.isPropertyAccessExpression(call.expression) && !call.expression.questionDotToken)
  assert.equal(name(call.expression.name), operation)
  assert.equal(call.arguments[0].getText(), callback)
  return call.expression.expression
}

function requests(node) {
  if (ts.isIfStatement(node)) {
    return '(ite ' + predicate(node.expression, {}) + ' ' + requests(node.thenStatement) + ' ' + requests(node.elseStatement) + ')'
  }
  assert.ok(ts.isBlock(node))
  const statements = node.statements
  const assign = statements.at(-1)
  assert.ok(ts.isExpressionStatement(assign) && ts.isBinaryExpression(assign.expression))
  assert.equal(assign.expression.operatorToken.kind, ts.SyntaxKind.EqualsToken)
  assert.equal(name(assign.expression.left), 'requested')
  const source = assign.expression.right.getText()
  if (statements.length === 1) {
    assert.ok(source === '[]' || source === 'runProviders')
    return source === '[]' ? 'false' : 'measured'
  }
  assert.equal(statements.length, 2)
  const preferred = binding(statements[0], 'preferred')
  // Any own batch entry with this normalized key counts, even with
  // multiple spellings. A preference alone cannot add a provider.
  assert.ok(ts.isNewExpression(preferred) && name(preferred.expression) === 'Set' && preferred.arguments.length === 1)
  const selected = reduction(preferred.arguments[0], 'map', '([provider]) => normalizeProviderName(provider)')
  const entries = reduction(selected, 'filter', '([, mode]) => mode === ProviderDispatchModes.batch')
  assert.equal(method(entries, 'Object', 'entries', 1)[0].getText(), 'input.projectModes ?? {}')
  assert.equal(ProviderDispatchModes.batch, 'batch')
  assert.equal(source, 'runProviders.filter(provider => preferred.has(provider))')
  return '(and measured preferred)'
}

function reason(node) {
  if (node.kind === ts.SyntaxKind.NullKeyword) return '""'
  if (!ts.isConditionalExpression(node)) return constant(node, 'ProviderBatchIneligibilityReasons')
  const condition = predicate(node.condition, { 'input.expectedSlots === null': '(not planned)', 'input.scoped': 'scoped' })
  return '(ite ' + condition + ' ' + reason(node.whenTrue) + ' ' + reason(node.whenFalse) + ')'
}

function write(stmt, target) {
  assert.ok(ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression))
  assert.equal(stmt.expression.operatorToken.kind, ts.SyntaxKind.EqualsToken)
  assert.equal(stmt.expression.left.getText(), target + '[provider]')
  return stmt.expression.right
}

function decision(loop) {
  assert.ok(ts.isForOfStatement(loop) && !loop.awaitModifier && ts.isBlock(loop.statement))
  assert.equal(loop.initializer.getText(), 'const provider')
  assert.equal(name(loop.expression), 'requested')
  const statements = loop.statement.statements
  assert.equal(statements.length, 5)
  const [run, availability, slots, frozen, accept] = statements
  assert.equal(binding(slots, 'slots').getText(),
    '(input.expectedSlots ?? []).filter(slot => normalizeProviderName(slot.provider) === provider)')
  // A batch mode and a refusal are disjoint outcomes; exactly one write
  // precedes each continue or the end of the iteration.
  let result = constant(write(accept, 'modes'), 'ProviderDispatchModes')
  assert.equal(result, '"batch"')
  for (const check of [frozen, availability, run]) {
    assert.ok(ts.isIfStatement(check) && !check.elseStatement && ts.isBlock(check.thenStatement))
    const block = check.thenStatement.statements
    assert.ok(block.length === 2 && ts.isContinueStatement(block[1]) && !block[1].label)
    const fields = { runLevel: '(distinct refusal "")', 'batchable.has(provider)': 'enabled' }
    if (check === frozen) {
      fields['slots.length === 0'] = '(not hasSlots)'
      fields['slots.some(slot => !slot.requestedModel?.trim())'] = 'missingModel'
    }
    const condition = predicate(check.expression, fields)
    const value = write(block[0], 'ineligible')
    const rejected = value.getText() === 'runLevel' ? 'refusal' : constant(value, 'ProviderBatchIneligibilityReasons')
    result = '(ite ' + condition + ' ' + rejected + ' ' + result + ')'
  }
  return result
}

export function dispatchClaims() {
  const claims = []
  for (const { tree, rule } of proofSources(dispatchRules)) {
    const symbols = declarations(tree)
    for (const id of ['Set', 'Object', 'Boolean']) assert.ok(!symbols.has(id))
    assert.equal(symbols.get('ProviderBatchIneligibilityReasons'), 1)
    for (const [id, from] of [['ProviderDispatchModes', './provider-batch.js'], ['RunTriggers', './run.js']]) {
      assert.equal(symbols.get(id), 1)
      assert.ok(tree.statements.some(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === from
        && !s.importClause.isTypeOnly && s.importClause.namedBindings?.elements?.some(p =>
          !p.propertyName && !p.isTypeOnly && p.name.text === id)))
    }
    assert.deepEqual(body(tree, 'normalizeProviderName', 'value').map(s => s.getText()), ["return value.trim().toLocaleLowerCase('en')"])
    const statements = body(tree, rule.name, 'input')
    assert.equal(statements.length, 9)
    const [roster, init, choose, level, enabled, modes, ineligible, loop, result] = statements
    assert.equal(binding(roster, 'runProviders').getText(), '[...new Set(input.providers.map(normalizeProviderName).filter(Boolean))].sort()')
    assert.equal(init.getText(), 'let requested: string[]')
    assert.equal(binding(enabled, 'batchable').getText(), 'new Set((input.batchEligibleProviders ?? []).map(normalizeProviderName))')
    for (const [statement, key] of [[modes, 'modes'], [ineligible, 'ineligible']]) {
      const value = binding(statement, key)
      assert.ok(ts.isAsExpression(value))
      assert.equal(value.expression.getText(), 'Object.create(null)')
    }
    assert.equal(result.getText(), 'return { modes, ineligible, requested }')
    const requested = requests(choose)
    // No explicit mode (null or undefined) is any value other than the two
    // recognized modes. No relation is needed between provider and run facts.
    const variables = { mode: 'String', trigger: 'String', measured: 'Bool', preferred: 'Bool' }
    const wanted = '(and measured (or (= mode "batch") (and (distinct mode "sync") (= trigger "scheduled") preferred)))'
    claims.push({ name: 'dispatch.requested', variables, actual: requested, expected: wanted })
    const refusal = reason(binding(level, 'runLevel'))
    claims.push({
      name: 'dispatch.resolution',
      variables: { ...variables, planned: 'Bool', scoped: 'Bool', enabled: 'Bool', hasSlots: 'Bool', missingModel: 'Bool' },
      actual: `(let ((refusal ${refusal})) (ite ${requested} ${decision(loop)} ""))`,
      expected: `(ite ${wanted}
        (ite (not planned) "not_plan_run"
        (ite scoped "scoped_run"
        (ite (= trigger "probe") "probe_run"
        (ite (not enabled) "batch_unavailable"
        (ite (and hasSlots (not missingModel)) "batch" "model_not_frozen"))))) "")`,
    })
  }
  return claims
}
