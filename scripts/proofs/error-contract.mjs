// Symbolically project factory arguments into the public error envelope.
// The finite branches concern missing inputs and active run IDs. Otherwise
// arguments are opaque symbols. Human copy is free to change around the
// required substitutions. Quoting and remediation helpers are opaque calls.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { declaration, declarations, name } from './syntax.mjs'

const file = 'packages/contracts/src/errors.ts'
const policy = new Map()

// Unless specified, the wire code is the screaming-snake factory name.
// Distinguish account configuration (422), caller auth (401), Canonry
// throttling (429) and upstream failures (502), which have different
// consequences for retries, session expiry and CLI exit status.
function rule(status, id, args = 'message details', code, projection) {
  assert.ok(!policy.has(id))
  policy.set(id, {
    status, args: args ? args.split(' ') : [],
    code: code ?? id.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase(),
    projection,
  })
}
rule(400, 'validationError')
rule(400, 'integrationNotConnected')
rule(401, 'authRequired', 'message')
rule(401, 'authInvalid', '')
rule(403, 'forbidden')
rule(403, 'storedOnlyRefused')
rule(409, 'conflict')
rule(409, 'operationInProgress')
rule(422, 'providersFailing')
rule(422, 'missingDependency')
rule(500, 'internalError')
rule(501, 'notImplemented', 'message')
rule(502, 'unknownOutcome')
rule(502, 'providerError')
rule(502, 'providerAuthError', 'message details', 'PROVIDER_AUTH')
rule(502, 'deliveryFailed', 'message')
rule(503, 'runtimeStateMissing')
rule(428, 'measurementDraftEtagRequired', '')

for (const [status, id, args] of [
  [404, 'notFound', 'entity id'], [409, 'alreadyExists', 'entity id'],
  [409, 'runNotCancellable', 'runId status'], [409, 'agentBusy', 'projectName'],
  [400, 'unsupportedKind', 'kind'],
]) rule(status, id, args, null, inputs => [Object.values(inputs)])

// Ordered slots are part of the contract. Never swap expected and actual,
// even when both revisions are nullable, or use the active revision as the
// run's revision in a refusal.
for (const [status, id, args, display = [], code] of [
  [409, 'scheduleVersionConflict', 'expectedUpdatedAt actualUpdatedAt'],
  [409, 'projectRevisionConflict', 'expected actual'],
  [409, 'measurementPlanRevisionConflict', 'expectedActiveRevision actualActiveRevision'],
  [409, 'measurementCompiledChecksumConflict', 'expectedCompiledChecksum actualCompiledChecksum'],
  [412, 'measurementDraftEtagStale', 'expectedEtag actualEtag'],
  [409, 'queryTrackingPreviewStale', 'expectedWorkspaceVersion actualWorkspaceVersion'],
  [422, 'measurementRunRevisionMismatch', 'runId runRevision activeRevision', ['runId', 'runRevision']],
  [400, 'measurementIdempotencyKeyRequired', 'operation', ['operation']],
  [409, 'measurementIdempotencyKeyConflict', 'operation', ['operation']],
  [429, 'researchDailyLimitExceeded', 'projectName limit date', ['limit']],
  [409, 'embedQueryLimitReached', 'limit attempted', ['limit'], 'EMBED_QUERY_LIMIT'],
  [422, 'noQueries', 'projectName', ['projectName']],
]) rule(status, id, args, code, inputs => [display.map(key => inputs[key]), inputs])

rule(429, 'quotaExceeded', 'metric details message', null,
  ({ metric, details, message }) => [message ?? [metric], details])
rule(502, 'providerRateLimited', 'message details', 'PROVIDER_ERROR',
  ({ message, details }) => [message, { ...details, reason: 'provider-rate-limited' }])
rule(409, 'runCancelled', 'runId message details', null,
  ({ runId, message, details }) => [message, { ...details, runId }])
const setup = Symbol('PROVIDER_SETUP_STEPS')
rule(503, 'noProvider', 'projectName details', null,
  ({ projectName, details }) => [[projectName, setup], { ...details, projectName, reason: 'provider-not-configured', remediation: setup }])
rule(503, 'noSnapshotProvider', '', 'NO_PROVIDER',
  () => [[setup], { reason: 'provider-not-configured', remediation: setup }])
rule(409, 'runInProgress', 'projectName kind activeRunId', null, ({ projectName, kind, activeRunId }) => {
  const remediation = ['activeRunRemediation', projectName, kind, activeRunId]
  return [
    [kind, ...(activeRunId ? [activeRunId] : []), projectName, remediation],
    { projectName, kind, ...(activeRunId ? { activeRunId } : {}), reason: 'run-in-progress', remediation },
  ]
})
rule(409, 'trackedQueriesLockedByRun', 'projectName activeRunId', 'RUN_IN_PROGRESS', ({ projectName, activeRunId }) => {
  const kind = 'answer-visibility'
  const remediation = ['activeRunRemediation', projectName, kind, activeRunId]
  return [[projectName, activeRunId, remediation].filter(x => x !== ''), { projectName, activeRunId, kind, reason: 'queries-locked-by-run', remediation }]
})
rule(400, 'providersNotApplicable', 'kind', 'VALIDATION_ERROR', ({ kind }, remediation) =>
  [[kind, remediation], { kind, reason: 'providers-not-applicable', remediation }])
rule(400, 'googleOAuthNotConfigured', 'target', 'VALIDATION_ERROR', ({ target }) => {
  const remediation = ['googleOAuthSetupSteps', target]
  return [[remediation], { reason: 'google-oauth-not-configured', remediation }]
})
// This higher-order helper keeps whichever refusal its caller supplied.
rule(null, 'notConnectedRefusal', 'factory cause integration projectName', 'caller', ({ cause, integration, projectName }) => {
  const remediation = ['connectSteps', integration, projectName]
  return [[cause, remediation], { integration, reason: 'integration-not-connected', remediation }]
})
rule(400, 'webAnalyticsNotConnected', 'project provider targetKey', 'INTEGRATION_NOT_CONNECTED', ({ project, provider, targetKey }) => {
  const source = provider === undefined ? '<id>' : ['shellQuote', provider]
  const scoped = targetKey !== undefined
  const cause = scoped ? [provider ?? 'web analytics', targetKey, project] : provider === undefined ? [project] : [provider, project]
  const remediation = [['shellQuote', project], source, ...(scoped ? [['shellQuote', targetKey]] : [])]
  return [[...cause, ...remediation], { integration: 'web-analytics', reason: 'integration-not-connected', remediation }]
})

const defaults = {
  kind: 'answer-visibility', message: {
    authRequired: 'Authentication required', forbidden: 'Forbidden', storedOnlyRefused: 'Stored-only mode refuses live or write operations',
  },
}

// Keep templates separate from uninterpreted helper calls. Nested templates
// concatenate their interpolations, in order, without re-parsing the text.
class Template {
  constructor(values) {
    this.values = values.flatMap(value => value instanceof Template ? value.values : value === '' ? [] : [value])
  }
}

function project(node, scope) {
  const read = expression => project(expression, scope)
  if (ts.isParenthesizedExpression(node)) return read(node.expression)
  if (ts.isIdentifier(node)) {
    assert.ok(scope.has(node.text), 'Unknown input ' + node.text)
    return scope.get(node.text)
  }
  if (ts.isPropertyAccessExpression(node)) {
    const key = member(node)
    assert.ok(scope.has('this.' + key))
    return scope.get('this.' + key)
  }
  if (ts.isStringLiteralLikeNode(node)) return node.text
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (ts.isTemplateExpression(node)) return new Template(node.templateSpans.map(span => read(span.expression)))
  if (ts.isCallExpression(node)) {
    const helper = name(node.expression)
    assert.ok(!node.questionDotToken && ['activeRunRemediation', 'googleOAuthSetupSteps', 'connectSteps', 'shellQuote'].includes(helper))
    return [helper, ...node.arguments.map(read)]
  }
  if (ts.isBinaryExpression(node)) {
    const key = name(node.left)
    if (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      assert.ok(['message', 'provider'].includes(key))
      return read(node.left) ?? read(node.right)
    }
    assert.ok(['provider', 'targetKey'].includes(key) && name(node.right) === 'undefined')
    const missing = read(node.left) === undefined
    if (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) return missing
    assert.equal(node.operatorToken.kind, ts.SyntaxKind.ExclamationEqualsEqualsToken)
    return !missing
  }
  if (ts.isConditionalExpression(node)) {
    const guard = node.condition
    if (ts.isBinaryExpression(guard)) assert.notEqual(guard.operatorToken.kind, ts.SyntaxKind.QuestionQuestionToken)
    else if (ts.isPropertyAccessExpression(guard)) assert.equal(member(guard), 'details')
    else assert.equal(name(guard), 'activeRunId')
    return read(guard) ? read(node.whenTrue) : read(node.whenFalse)
  }
  assert.ok(ts.isObjectLiteralExpression(node))
  let record = {}
  for (const field of node.properties) {
    if (ts.isSpreadAssignment(field)) {
      const spread = read(field.expression)
      assert.ok(spread === undefined || spread?.constructor === Object)
      record = { ...record, ...spread }
    } else {
      const key = name(field.name)
      assert.notEqual(key, '__proto__')
      assert.ok(ts.isPropertyAssignment(field) || (ts.isShorthandPropertyAssignment(field) && !field.objectAssignmentInitializer))
      assert.ok(!Object.hasOwn(record, key) || record[key] === collision, 'Duplicate key ' + key)
      record[key] = read(field.initializer ?? field.name)
    }
  }
  return record
}

function member(node) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.expression.kind === ts.SyntaxKind.ThisKeyword)
  return name(node.name)
}

// Compose the public fields with the envelope actually returned by toJSON.
// Keep statusCode off the wire and omit details iff they were not supplied.
function envelope(cls) {
  const [base] = cls.heritageClauses
  assert.ok(base.token === ts.SyntaxKind.ExtendsKeyword && name(base.types[0].expression) === 'Error')
  const methods = cls.members.filter(m => {
    if (!ts.isPropertyDeclaration(m)) return true
    assert.ok(!m.initializer && ts.isIdentifier(m.name))
    return false
  })
  assert.equal(methods.length, 2)
  const [ctor, method] = methods
  assert.ok(ts.isConstructorDeclaration(ctor) && ts.isMethodDeclaration(method) && name(method.name) === 'toJSON')
  assert.ok(!method.modifiers?.length && !method.asteriskToken && !method.parameters.length)
  assert.equal(method.body.statements.length, 1)
  const [result] = method.body.statements
  assert.ok(ts.isReturnStatement(result))
  assert.deepEqual(ctor.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken && !p.modifiers?.length)
    return name(p.name)
  }), ['code', 'message', 'statusCode', 'details'])
  const [init, ...writes] = ctor.body.statements
  assert.ok(ts.isExpressionStatement(init) && ts.isCallExpression(init.expression))
  assert.equal(init.expression.expression.kind, ts.SyntaxKind.SuperKeyword)
  assert.deepEqual(init.expression.arguments.map(name), ['message'])
  for (const details of detailRecords) {
    const message = Symbol('message')
    const code = Symbol('code')
    const statusCode = Symbol('statusCode')
    const args = new Map(Object.entries({ message, code, statusCode, details }))
    const fields = { message }
    for (const stmt of writes) {
      assert.ok(ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression))
      const { left, operatorToken, right } = stmt.expression
      assert.equal(operatorToken.kind, ts.SyntaxKind.EqualsToken)
      const key = member(left)
      assert.ok(!Object.hasOwn(fields, key))
      fields[key] = project(right, args)
    }
    assert.deepEqual(fields, { name: 'AppError', message, code, statusCode, details })
    const scope = new Map(Object.entries(fields).map(([key, value]) => ['this.' + key, value]))
    assert.deepEqual(project(result.expression, scope), { error: { message, code, ...(details === undefined ? {} : { details }) } })
  }
  return [ctor, method]
}

// Unknown detail keys travel as a single untouched remainder. Include a
// competing value for every key a factory may own, plus the empty case.
const collision = Symbol('caller detail')
const detailRecords = [undefined, {}, { extra: Symbol('rest'), reason: collision, projectName: collision, runId: collision, remediation: collision }]

function* inputs(params, index = 0) {
  if (index === params.length) {
    yield {}
    return
  }
  const param = params[index]
  const key = name(param.name)
  const values = key === 'details' ? detailRecords : [Symbol(key)]
  if (key === 'activeRunId') values.push('')
  if (key !== 'details' && (param.questionToken || param.initializer)) values.push(undefined)
  for (const value of values) {
    for (const tail of inputs(params, index + 1)) yield { [key]: value, ...tail }
  }
}

const delegates = new Set(['validationError', 'integrationNotConnected', 'providerError'])

function result(id, node, scope) {
  assert.ok(ts.isReturnStatement(node))
  const call = node.expression
  assert.ok((ts.isNewExpression(call) || ts.isCallExpression(call)) && !call.questionDotToken)
  const target = name(call.expression)
  const args = call.arguments.map(arg => project(arg, scope))
  if (ts.isNewExpression(call)) {
    assert.ok(target === 'AppError' && (args.length === 3 || args.length === 4))
    return args
  }
  assert.ok(!delegates.has(id), 'Recursive error delegation ' + id)
  assert.equal(args.length, 2)
  if (target === 'factory') {
    assert.ok(scope.has('factory'))
    return ['caller', args[0], null, args[1]]
  }
  // Delegation is allowed only to factories checked separately for
  // unchanged message and details forwarding.
  assert.ok(delegates.has(target))
  const { code, status } = policy.get(target)
  return [code, args[0], status, args[1]]
}

function factory(fn, globals) {
  const id = name(fn.name)
  const { code, status, args, projection } = policy.get(id)
  assert.ok(!fn.asteriskToken && fn.modifiers.length === 1 && fn.modifiers[0].kind === ts.SyntaxKind.ExportKeyword)
  assert.deepEqual(fn.parameters.map(p => {
    assert.ok(!p.dotDotDotToken)
    const key = name(p.name)
    const fallback = key === 'kind' && id === 'runInProgress' ? defaults.kind : key === 'message' ? defaults.message[id] : undefined
    assert.equal(p.initializer && project(p.initializer, globals), fallback, id)
    return key
  }), args, id)
  for (const input of inputs(fn.parameters)) {
    const scope = new Map(globals)
    for (const p of fn.parameters) {
      const key = name(p.name)
      if (input[key] === undefined && p.initializer) input[key] = project(p.initializer, globals)
      scope.set(key, input[key])
    }
    for (const stmt of fn.body.statements.slice(0, -1)) {
      const [key, expr] = declaration(stmt)
      assert.ok(!scope.has(key) && ['remediation', 'cause', 'source', 'scope'].includes(key))
      scope.set(key, project(expr, scope))
    }
    const [actualCode, message, actualStatus, details] = result(id, fn.body.statements.at(-1), scope)
    assert.equal(actualCode, code, id)
    assert.equal(actualStatus, status, id)
    const remediation = scope.get('remediation')
    if (id === 'providersNotApplicable') assert.ok(typeof remediation === 'string' && remediation.trim().length)
    const [text, fields] = projection ? projection(input, remediation)
      : [Object.hasOwn(input, 'message') ? input.message : [], input.details]
    if (Array.isArray(text) && !text.length) assert.ok(typeof message === 'string' && message.trim().length, id)
    else assert.deepEqual(message instanceof Template ? message.values : message, text, id + ' message')
    assert.deepEqual(details?.remediation instanceof Template ? { ...details, remediation: details.remediation.values } : details, fields, id + ' details')
  }
}

export function errorSites() {
  const sites = []
  for (const { tree } of proofSources([{ file }])) {
    const bindings = declarations(tree)
    for (const key of ['AppError', 'activeRunRemediation', 'connectSteps', 'googleOAuthSetupSteps', 'shellQuote',
      'PROVIDER_RATE_LIMITED_REASON', 'PROVIDER_SETUP_STEPS', ...policy.keys()]) assert.equal(bindings.get(key), 1, key)
    assert.ok(!bindings.has('undefined') && !bindings.has('Error'))
    const globals = new Map()
    for (const stmt of tree.statements) {
      if (ts.isClassDeclaration(stmt) && name(stmt.name) === 'AppError') {
        for (const fn of envelope(stmt)) sites.push({ file, start: fn.getStart() })
      }
      if (ts.isVariableStatement(stmt)) {
        const [key, initializer] = declaration(stmt)
        if (stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) assert.ok(ts.isStringLiteral(initializer), key)
        if (key === 'PROVIDER_SETUP_STEPS') {
          assert.ok(ts.isStringLiteral(initializer) && initializer.text.trim().length)
          globals.set(key, setup)
        }
        if (key === 'PROVIDER_RATE_LIMITED_REASON') globals.set(key, project(initializer, globals))
      }
      if (!ts.isFunctionDeclaration(stmt) || !stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue
      if ([ts.SyntaxKind.StringKeyword, ts.SyntaxKind.BooleanKeyword].includes(stmt.type?.kind)) continue
      assert.equal(stmt.type?.typeName?.text, 'AppError', name(stmt.name))
      assert.ok(policy.has(name(stmt.name)), 'Unclassified error factory ' + name(stmt.name))
      factory(stmt, globals)
      sites.push({ file, start: stmt.getStart() })
    }
  }
  assert.equal(sites.length, policy.size + 2, 'Missing AppError factory or envelope')
  return sites
}
