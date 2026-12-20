// The input alphabet consists of normalized execution/provider strings. Trust
// standard trim, en lowercase, JSON array serialization and Map/Set semantics.
// Lower the loop over recorded answers, including duplicates and unbound rows.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { call, declaration, method, name } from './syntax.mjs'

export const slotRules = [
  { file: 'packages/contracts/src/measurement-service.ts', name: 'measurementSlotKey' },
  { file: 'packages/api-routes/src/measurement-run-completeness.ts', name: 'slotState' },
]

function source(fn, params) {
  assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
  assert.deepEqual(fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken && !p.questionToken)
    return name(p.name)
  }), params)
  return [...fn.body.statements]
}

function projection(fn) {
  const statements = source(fn, ['executionId', 'provider'])
  assert.ok(statements.length === 1 && ts.isReturnStatement(statements[0]))
  const [tuple] = method(statements[0].expression, 'JSON', 'stringify', 1)
  assert.ok(ts.isArrayLiteralExpression(tuple) && tuple.elements.length === 2)
  const fields = tuple.elements.map(expr => {
    if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)
        && expr.expression.name.text === 'trim') {
      method(expr, 'executionId', 'trim', 0)
      return 'id'
    }
    assert.ok(ts.isCallExpression(expr) && !expr.questionDotToken && expr.arguments.length === 1)
    assert.ok(ts.isStringLiteral(expr.arguments[0]) && expr.arguments[0].text === 'en')
    assert.ok(ts.isPropertyAccessExpression(expr.expression) && !expr.expression.questionDotToken)
    assert.equal(name(expr.expression.name), 'toLocaleLowerCase')
    method(expr.expression.expression, 'provider', 'trim', 0)
    return 'provider'
  })
  return `
function FrozenSlot(id: string, provider: string): (string,string) {
  (${fields.join(', ')})
}
`
}

function collection(statement, owner, type) {
  const [id, value] = declaration(statement)
  assert.equal(id, owner)
  assert.ok(ts.isNewExpression(value) && name(value.expression) === type && value.arguments.length === 0)
}

function loop(stmt, variable) {
  assert.ok(ts.isForOfStatement(stmt) && !stmt.awaitModifier && ts.isBlock(stmt.statement))
  assert.ok(ts.isVariableDeclarationList(stmt.initializer) && (stmt.initializer.flags & ts.NodeFlags.Const))
  assert.equal(stmt.initializer.declarations.length, 1)
  assert.equal(name(stmt.initializer.declarations[0].name), variable)
  return [...stmt.statement.statements]
}

function negate(node, predicate) {
  if (!ts.isPrefixUnaryExpression(node)) return predicate(node)
  assert.equal(node.operator, ts.SyntaxKind.ExclamationToken)
  return '!(' + predicate(node.operand) + ')'
}

function membership(node) {
  return negate(node, call => {
    assert.equal(name(method(call, 'expected', 'has', 1)[0]), 'key')
    return 'key in expected'
  })
}

function fold(fn) {
  const body = source(fn, ['manifest', 'rows'])
  assert.equal(body.length, 6)
  const [map, load, set, flag, scan, result] = body
  collection(map, 'expected', 'Map')
  assert.ok(ts.isTryStatement(load) && !load.finallyBlock && load.catchClause && load.tryBlock.statements.length === 1)
  const [build] = load.tryBlock.statements
  const init = loop(build, 'slot')
  assert.equal(build.expression.getText(), 'parseMeasurementRunManifestV1(manifest).expectedSlots')
  assert.ok(init.length === 2 && ts.isExpressionStatement(init[1]))
  const [provider, normalized] = declaration(init[0])
  assert.equal(provider, 'provider')
  assert.equal(normalized.getText(), "slot.provider.trim().toLocaleLowerCase('en')")
  const [index, entry] = method(init[1].expression, 'expected', 'set', 2)
  assert.deepEqual(call(index, 'measurementSlotKey', 2).map(arg => arg.getText()), ['slot.executionId', 'provider'])
  assert.ok(ts.isObjectLiteralExpression(entry))
  assert.deepEqual(entry.properties.map(p => p.getText()), [
    'executionId: slot.executionId', 'provider', 'requestedModel: slot.requestedModel ?? null',
  ])
  collection(set, 'recorded', 'Set')
  assert.equal(flag.getText(), 'let hasUnboundSnapshot = false')
  const statements = loop(scan, 'row')
  assert.equal(name(scan.expression), 'rows')
  assert.equal(statements.length, 4)
  const [execution, skip, slot, record] = statements
  const [id, trimmed] = declaration(execution)
  assert.equal(id, 'executionId')
  assert.equal(trimmed.getText(), 'row.executionId?.trim()')
  assert.ok(ts.isIfStatement(skip) && !skip.elseStatement && ts.isBlock(skip.thenStatement))
  const unbound = negate(skip.expression, e => {
    assert.equal(name(e), id)
    return 'row.0 != ""'
  })
  assert.deepEqual(skip.thenStatement.statements.map(s => s.getText()), ['hasUnboundSnapshot = true', 'continue'])
  const [key, encoded] = declaration(slot)
  assert.equal(key, 'key')
  assert.deepEqual(call(encoded, 'measurementSlotKey', 2).map(arg => arg.getText()), [id, 'row.provider'])
  assert.ok(ts.isIfStatement(record) && !record.elseStatement && ts.isExpressionStatement(record.thenStatement))
  assert.equal(name(method(record.thenStatement.expression, 'recorded', 'add', 1)[0]), key)

  assert.ok(ts.isReturnStatement(result) && ts.isObjectLiteralExpression(result.expression))
  const fields = result.expression.properties
  assert.equal(fields.length, 6)
  const [planned, readable, expected, missing, executed, unboundFlag] = fields
  assert.deepEqual([planned, readable, expected, executed, unboundFlag].map(e => e.getText()), [
    'planned: true', 'readable: true', 'expected: [...expected.values()]', 'executed: recorded.size', 'hasUnboundSnapshot',
  ])
  assert.ok(ts.isPropertyAssignment(missing) && name(missing.name) === 'missing')
  const filter = missing.initializer
  assert.ok(ts.isCallExpression(filter) && !filter.questionDotToken && filter.arguments.length === 1)
  assert.equal(filter.arguments[0].getText(), '([, slot]) => slot')
  assert.ok(ts.isPropertyAccessExpression(filter.expression) && !filter.expression.questionDotToken)
  assert.equal(name(filter.expression.name), 'map')
  const predicate = filter.expression.expression
  assert.ok(ts.isCallExpression(predicate) && !predicate.questionDotToken && predicate.arguments.length === 1)
  assert.equal(predicate.expression.getText(), '[...expected].filter')
  const [cb] = predicate.arguments
  assert.ok(ts.isArrowFunction(cb) && !cb.modifiers?.length && cb.parameters.length === 1 && cb.parameters[0].getText() === '[key]')
  const absent = negate(cb.body, e => {
    assert.equal(name(method(e, 'recorded', 'has', 1)[0]), 'key')
    return 'key in recorded'
  })
  return `
opaque function SlotFold(expected: set<(string,string)>, rows: seq<(string,string)>): (set<(string,string)>,bool)
  decreases |rows|
{
  if |rows| == 0 then ({}, false) else
  var row := rows[|rows|-1];
  var prior := SlotFold(expected, rows[..|rows|-1]);
  var key := FrozenSlot(row.0, row.1);
  if ${unbound} then (prior.0, true)
  else if ${membership(record.expression)} then (prior.0 + {key}, prior.1)
  else prior
}

function MissingSlots(expected: set<(string,string)>, recorded: set<(string,string)>): set<(string,string)> {
  set key | key in expected && ${absent}
}
`
}

export function slotProof() {
  let out = ''
  for (const { tree, rule } of proofSources(slotRules)) {
    const matches = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === rule.name)
    assert.equal(matches.length, 1, rule.name)
    if (rule.name === 'measurementSlotKey') out += projection(matches[0])
    else {
      const imports = tree.statements.filter(s => ts.isImportDeclaration(s)
        && s.moduleSpecifier.text === '@canonry/canonry-contracts' && !s.importClause.isTypeOnly)
      assert.equal(imports.length, 1)
      const names = imports[0].importClause.namedBindings.elements.map(s => {
        assert.ok(!s.isTypeOnly && !s.propertyName)
        return name(s.name)
      })
      assert.ok(names.includes('measurementSlotKey') && names.includes('parseMeasurementRunManifestV1'))
      out += fold(matches[0])
    }
  }
  return out + readFileSync(new URL('./slots.dfy', import.meta.url), 'utf8')
}
