// A RunState preserves SQL nullness. A present manifest need not be valid.
// Stop at the parser call, before slot construction or provider dispatch.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { plannedMeasurementRun } from '../../packages/api-routes/src/measurement-run-completeness.ts'
import { query } from './query.mjs'
import { proofSources } from './sources.mjs'
import { call, declaration, name } from './syntax.mjs'

function planned() {
  const { sql, params } = query(plannedMeasurementRun)
  assert.equal(params.length, 0)
  const expression = /^\((.+) (and|or) (.+)\)$/.exec(sql)
  assert.ok(expression, sql)
  function term(text) {
    const test = /^"runs"\."measurement_(plan_version_id|manifest)" is (not )?null$/.exec(text)
    assert.ok(test, text)
    const present = test[1] === 'plan_version_id' ? 'hasRevision' : 'hasManifest'
    return test[2] ? present : '!' + present
  }
  return term(expression[1]) + (expression[2] === 'or' ? ' || ' : ' && ') + term(expression[3])
}

function field(node, run) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken && name(node.expression) === run)
  const key = name(node.name)
  assert.ok(key === 'measurementPlanVersionId' || key === 'measurementManifest')
  return key === 'measurementPlanVersionId' ? 'hasRevision' : 'hasManifest'
}

function condition(node, run) {
  if (ts.isParenthesizedExpression(node)) return condition(node.expression, run)
  assert.ok(ts.isBinaryExpression(node))
  const op = node.operatorToken.getText()
  if (op === '&&' || op === '||') {
    return '(' + condition(node.left, run) + ' ' + op + ' ' + condition(node.right, run) + ')'
  }
  assert.ok((op === '===' || op === '!==') && node.right.kind === ts.SyntaxKind.NullKeyword)
  return (op === '===' ? '!' : '') + field(node.left, run)
}

function branch(statement, run) {
  assert.ok(ts.isIfStatement(statement) && !statement.elseStatement)
  let action = statement.thenStatement
  if (ts.isBlock(action)) {
    assert.equal(action.statements.length, 1)
    action = action.statements[0]
  }
  const guard = condition(statement.expression, run)
  if (ts.isReturnStatement(action)) {
    assert.equal(action.expression.kind, ts.SyntaxKind.NullKeyword)
    return `if ${guard} then ReturnPlanless else`
  }
  assert.ok(ts.isThrowStatement(action) && ts.isNewExpression(action.expression))
  const error = action.expression
  assert.ok(name(error.expression) === 'Error' && error.arguments.length === 1)
  const [message] = error.arguments
  assert.ok(ts.isStringLiteral(message) && message.text.startsWith('MEASUREMENT_PLAN_INCOMPLETE:'))
  return `if ${guard} then RejectIncomplete else`
}

function dispatch(tree) {
  const parser = 'parseMeasurementRunManifestV1'
  assert.ok(tree.statements.some(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === '@canonry/canonry-contracts'
    && !s.importClause.isTypeOnly && s.importClause.namedBindings?.elements?.some(spec =>
      name(spec.name) === parser && !spec.isTypeOnly && !spec.propertyName)))
  const matches = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === 'resolvePlanExecution')
  assert.equal(matches.length, 1)
  const [fn] = matches
  assert.ok(!fn.asteriskToken && !fn.modifiers?.length && fn.parameters.length === 2)
  const [run] = fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken && !p.questionToken)
    return name(p.name)
  })
  // Even declarations after these guards can shadow the imported parser.
  function visit(node) {
    if (ts.isIdentifier(node) && node.parent.name === node) assert.ok(node.text !== parser && node.text !== 'Error')
    node.forEachChild(visit)
  }
  visit(fn)
  const [first, second, parse] = fn.body.statements
  const [, invoke] = declaration(parse)
  const [input] = call(invoke, parser, 1)
  assert.equal(field(input, run), 'hasManifest')
  return `${branch(first, run)}
  ${branch(second, run)}
  ParseFrozenManifest`
}

export function planPresenceProof() {
  for (const { tree } of proofSources([{ file: 'packages/canonry/src/job-runner.ts' }])) {
    return `
datatype PlanStep = ReturnPlanless | RejectIncomplete | ParseFrozenManifest

function NextPlanStep(hasRevision: bool, hasManifest: bool): PlanStep {
  ${dispatch(tree)}
}

lemma PlanPresence(hasRevision: bool, hasManifest: bool)
  ensures (${planned()}) <==> NextPlanStep(hasRevision, hasManifest) != ReturnPlanless
  ensures NextPlanStep(hasRevision, hasManifest) == ReturnPlanless <==> !hasRevision && !hasManifest
  ensures NextPlanStep(hasRevision, hasManifest) == RejectIncomplete <==> hasRevision != hasManifest
  ensures NextPlanStep(hasRevision, hasManifest) == ParseFrozenManifest <==> hasRevision && hasManifest
{}
`
  }
}
