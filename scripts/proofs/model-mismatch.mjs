// Normalization starts with the native suffix match on a trimmed string.
// The match supplies two decimal fields and the prefix length. No assumption
// about a provider's model list, model statuses or timestamps is required.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { declaration, declarations, imported, name } from './syntax.mjs'

const contracts = 'packages/contracts/src/analytics.ts'
const evidence = 'packages/api-routes/src/model-evidence.ts'
const route = 'packages/api-routes/src/analytics.ts'

export const mismatchRules = [
  { file: contracts, name: 'normalizeModelId' },
  { file: contracts, name: 'modelIdsEquivalent' },
  { file: evidence, name: 'modelEvidenceMismatched' },
]

function body(scope, key, args) {
  const matches = scope.statements.filter(s => ts.isFunctionDeclaration(s) && s.name.text === key)
  assert.equal(matches.length, 1, key)
  const [fn] = matches
  assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword && !(key === 'analyticsRoutes' && m.kind === ts.SyntaxKind.AsyncKeyword)))
  if (args) assert.deepEqual(fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken)
    return name(p.name)
  }), args)
  return fn.body
}

const ops = new Map([['&&', 'and'], ['||', 'or'], ['===', '='], ['!==', 'distinct'],
  ['<', '<'], ['>', '>'], ['<=', '<='], ['>=', '>=']])

function expression(n, fields) {
  if (ts.isParenthesizedExpression(n)) return expression(n.expression, fields)
  if (ts.isNumericLiteral(n) && /^\d{1,6}$/.test(n.text)) return n.text
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken)
    return '(not ' + expression(n.operand, fields) + ')'
  if (ts.isBinaryExpression(n)) {
    const op = ops.get(n.operatorToken.getText())
    assert.ok(op)
    return '(' + op + ' ' + expression(n.left, fields) + ' ' + expression(n.right, fields) + ')'
  }
  if (ts.isConditionalExpression(n)) {
    return '(ite ' + [n.condition, n.whenTrue, n.whenFalse].map(part => expression(part, fields)).join(' ') + ')'
  }
  assert.ok(Object.hasOwn(fields, n.getText()), n.getText())
  return fields[n.getText()]
}

function guard(stmt, action, fields) {
  assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement)
  assert.equal(stmt.thenStatement.getText(), action)
  return expression(stmt.expression, fields)
}

function normalize(tree) {
  const symbols = declarations(tree)
  assert.ok(!symbols.has('Number'))
  assert.equal(symbols.get('DATED_SNAPSHOT_SUFFIX'), 1)
  const suffix = tree.statements.filter(ts.isVariableStatement)
    .find(s => s.declarationList.declarations[0].name.text === 'DATED_SNAPSHOT_SUFFIX')
  const [, pattern] = declaration(suffix)
  assert.equal(pattern.getText(), String.raw`/-\d{4}(-?)(\d{2})\1(\d{2})$/`)
  const statements = body(tree, 'normalizeModelId', ['model']).statements
  const [trim, match, absent, month, day, implausible, slice, result] = statements
  assert.equal(statements.length, 8)
  assert.equal(trim.getText(), 'const trimmed = model.trim()')
  assert.equal(match.getText(), 'const match = DATED_SNAPSHOT_SUFFIX.exec(trimmed)')
  assert.equal(month.getText(), 'const month = Number(match[2])')
  assert.equal(day.getText(), 'const day = Number(match[3])')
  assert.equal(slice.getText(), 'const base = trimmed.slice(0, match.index)')
  assert.ok(ts.isReturnStatement(result))
  const fields = { match: 'matched', month: 'm', day: 'd', 'base.length': 'n', base: 'true', trimmed: 'false' }
  // A Boolean tag distinguishes the exact prefix from the untouched input.
  // A missing capture exits before either capture index can be read.
  const rejects = [guard(absent, 'return trimmed', { match: 'matched' }),
    guard(implausible, 'return trimmed', { month: 'm', day: 'd' })]
  assert.equal(rejects[0], '(not matched)')
  return {
    name: 'models.removeOnlyDatedSuffixes',
    variables: { matched: 'Bool', m: 'Int', d: 'Int', n: 'Int' },
    actual: '(ite (or ' + rejects.join(' ') + ') false ' + expression(result.expression, fields) + ')',
    expected: '(and matched (>= n 1) (<= 1 m 12) (<= 1 d 31))',
  }
}

function equivalent(tree) {
  assert.equal(declarations(tree).get('normalizeModelId'), 1)
  const statements = body(tree, 'modelIdsEquivalent', ['a', 'b']).statements
  assert.ok(statements.length === 1 && ts.isReturnStatement(statements[0]))
  return expression(statements[0].expression, { 'normalizeModelId(a)': 'requestedId', 'normalizeModelId(b)': 'servedId' })
}

function mismatch(tree, equal) {
  imported(tree, '@canonry/canonry-contracts', 'modelIdsEquivalent')
  const statements = body(tree, 'modelEvidenceMismatched', ['configured', 'served']).statements
  const [refuse, result] = statements
  assert.ok(statements.length === 2 && ts.isReturnStatement(result))
  const fields = {
    'configured.status': 'requestedStatus', 'served.status': 'servedStatus', "'known'": '"known"',
    'modelIdsEquivalent(configured.model, served.model)': equal,
  }
  assert.equal(refuse.expression.getText(), "configured.status !== 'known' || served.status !== 'known'")
  return '(ite ' + guard(refuse, 'return false', fields) + ' false ' + expression(result.expression, fields) + ')'
}

function publish(tree, decision) {
  imported(tree, '@canonry/canonry-contracts', 'ownValue')
  imported(tree, './model-evidence.js', 'modelEvidenceMismatched')
  assert.ok(!declarations(tree).has('Object'))
  const metrics = body(body(tree, 'analyticsRoutes'), 'metrics')
  const index = metrics.statements.findIndex(s => ts.isVariableStatement(s)
    && s.declarationList.declarations[0].name.text === 'modelServiceMismatch')
  assert.ok(index >= 0 && declarations(tree).get('modelServiceMismatch') === 1)
  assert.equal(declaration(metrics.statements[index])[1].expression.getText(), 'Object.create(null)')
  const loop = metrics.statements[index + 1]
  assert.ok(ts.isForOfStatement(loop) && !loop.awaitModifier)
  assert.equal(loop.initializer.getText(), 'const [provider, served]')
  assert.equal(loop.expression.getText(), 'Object.entries(servedModelAttribution)')
  const [configured, missing, agreed, profile, report] = loop.statement.statements
  assert.equal(loop.statement.statements.length, 5)
  assert.equal(configured.getText(), 'const configured = ownValue(modelAttribution, provider)?.latestObservation')
  const fields = {
    configured: 'present', 'configured.observedAt': 'requestedAt', 'served.latestObservation.observedAt': 'servedAt',
    'modelEvidenceMismatched(configured.state, served.latestObservation.state)': decision,
    'configured.state.status': 'requestedStatus', "'known'": '"known"',
    'isOpenRouterRoute(provider)': 'openRouter', 'provider.endsWith(`:${configured.state.model}`)': 'routeNamesIt',
  }
  imported(tree, '@canonry/canonry-contracts', 'isOpenRouterRoute')
  // Preserve short-circuit access. Reading state before the availability
  // test is invalid even if a total Boolean formula simplifies identically.
  assert.ok(ts.isBinaryExpression(missing.expression) && missing.expression.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  assert.equal(missing.expression.left.getText(), '!configured')
  const skips = [guard(missing, 'continue', fields), guard(agreed, 'continue', fields), guard(profile, 'continue', fields)]
  assert.ok(ts.isExpressionStatement(report) && ts.isBinaryExpression(report.expression))
  assert.equal(report.expression.operatorToken.kind, ts.SyntaxKind.EqualsToken)
  assert.equal(report.expression.left.getText(), 'modelServiceMismatch[provider]')
  assert.deepEqual(report.expression.right.properties.map(p => p.getText()), [
    'observedAt: served.latestObservation.observedAt', 'configured: configured.state', 'served: served.latestObservation.state',
  ])
  return '(not (or ' + skips.join(' ') + '))'
}

export function mismatchClaims() {
  const claims = []
  const variables = { requestedId: 'String', servedId: 'String' }
  let equal
  let decision
  const expected = '(and (= requestedStatus "known") (= servedStatus "known") (distinct requestedId servedId))'
  for (const { tree, rule } of proofSources([...mismatchRules, { file: route }])) {
    if (rule.name === 'normalizeModelId') claims.push(normalize(tree))
    else if (rule.name === 'modelIdsEquivalent') {
      equal = equivalent(tree)
      claims.push({ name: 'models.equivalent', variables, actual: equal, expected: '(= requestedId servedId)' })
    } else if (rule.name === 'modelEvidenceMismatched') {
      decision = mismatch(tree, equal)
      claims.push({ name: 'models.substituted', variables: { ...variables, requestedStatus: 'String', servedStatus: 'String' },
        actual: decision, expected })
    } else {
      claims.push({ name: 'models.currentSubstitution',
        variables: { ...variables, requestedStatus: 'String', servedStatus: 'String', present: 'Bool', openRouter: 'Bool', routeNamesIt: 'Bool', requestedAt: 'String', servedAt: 'String' },
        actual: publish(tree, decision), expected: '(and present (= requestedAt servedAt) (or openRouter (not routeNamesIt)) ' + expected + ')' })
    }
  }
  return claims
}
