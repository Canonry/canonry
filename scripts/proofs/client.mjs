// A path parameter is a symbol for the corresponding positional argument.
// Follow each symbol through the primary invoke closure, the actual import
// and the generated request. The caller supplies the independent operation
// contract. Nothing here assumes a particular project name or resource ID.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import * as ts from 'typescript/ast'
import * as sdk from '../../packages/api-client-generated/src/generated/sdk.gen.ts'
import * as publicSdk from '../../packages/api-client-generated/src/index.ts'
import { inputContracts, verifyInputs } from './client-inputs.mjs'
import { proofSources } from './sources.mjs'
import { name } from './syntax.mjs'

const clientFile = 'packages/canonry/src/client.ts'
const generatedFile = 'packages/api-client-generated/src/generated/sdk.gen.ts'
const clientPackage = '@canonry/canonry-api-client'

// Infrastructure, raw streams, composites without an SDK call of their own
// and the doctor branch (instance or project) are outside single dispatch.
const indirect = new Set([
  'requestSignal', 'probeBasePath', 'refreshHeyClientBaseUrl', 'invoke', 'measurementDraftMutationHeaders',
  'requireReviewField', 'requireGaRevisionSupport',
  'streamPost', 'downloadResultsExport', 'failedRun', 'getServerUpdateAvailable', 'runDoctor',
])

const idAliases = new Map([
  ['campaigns', 'campaignId'], ['ad-groups', 'adGroupId'], ['ads', 'adId'],
  ['sources', 'sourceId'], ['sessions', 'sessionId'],
])

function field(node, key) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  assert.equal(name(node.name), key)
  return node.expression
}

function argument(call) {
  assert.ok(ts.isCallExpression(call) && !call.questionDotToken)
  assert.equal(call.arguments.length, 1)
  return call.arguments[0]
}

// Generated metadata consists of data literals and a spread of the headers.
// Evaluating it must not have any effects on the options being forwarded.
function metadata(node, options) {
  if (ts.isStringLiteral(node)) return
  if (ts.isArrayLiteralExpression(node)) {
    for (const item of node.elements) metadata(item, options)
    return
  }
  assert.ok(ts.isObjectLiteralExpression(node))
  for (const property of node.properties) {
    if (ts.isSpreadAssignment(property)) {
      const source = property.expression
      assert.ok(ts.isPropertyAccessExpression(source) && name(source.name) === 'headers')
      assert.equal(name(source.expression), options)
    } else {
      assert.ok(ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name))
      metadata(property.initializer, options)
    }
  }
}

// The generated SDK selects the supplied client and spreads the complete
// options into a request with a fixed verb and template. No later path field
// or spread may replace the caller's projection.
function generatedOperations(tree) {
  const operations = new Map()
  for (const statement of tree.statements.filter(ts.isVariableStatement)) {
    assert.ok(statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
    assert.ok(statement.declarationList.flags & ts.NodeFlags.Const)
    for (const declaration of statement.declarationList.declarations) {
      const id = name(declaration.name)
      assert.ok(!operations.has(id), id)
      const fn = declaration.initializer
      assert.ok(ts.isArrowFunction(fn) && fn.parameters.length === 1 && !fn.parameters[0].dotDotDotToken)
      const options = name(fn.parameters[0].name)
      const request = argument(fn.body)
      const verb = name(fn.body.expression.name)
      const receiver = field(fn.body.expression, verb)
      assert.ok(ts.isParenthesizedExpression(receiver))
      const select = receiver.expression
      assert.ok(ts.isBinaryExpression(select) && select.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
      assert.ok(ts.isPropertyAccessExpression(select.left) && name(select.left.name) === 'client')
      assert.equal(name(select.left.expression), options)
      assert.ok(ts.isObjectLiteralExpression(request))
      let forwarded = false
      let url
      for (const property of request.properties) {
        if (ts.isSpreadAssignment(property)) {
          assert.ok(!forwarded && name(property.expression) === options, id)
          forwarded = true
        } else {
          assert.ok(ts.isPropertyAssignment(property))
          const key = name(property.name)
          if (key === 'url') {
            assert.ok(!url && ts.isStringLiteral(property.initializer))
            url = property.initializer.text
          } else {
            assert.ok(key === 'security' || key === 'headers', id)
            metadata(property.initializer, options)
            if (key === 'headers') {
              const headers = property.initializer.properties
              assert.ok(forwarded && ts.isSpreadAssignment(headers.at(-1)), id)
            }
          }
        }
      }
      assert.ok(forwarded && url, id)
      operations.set(id, verb.toUpperCase() + ' ' + url)
    }
  }
  return operations
}

function imports(tree, operations) {
  const fromClient = createRequire(resolve(clientFile))
  assert.equal(fromClient.resolve(clientPackage), resolve('packages/api-client-generated/src/index.ts'))
  const bindings = new Map()
  for (const statement of tree.statements.filter(ts.isImportDeclaration)) {
    if (statement.moduleSpecifier.text !== clientPackage || statement.importClause?.isTypeOnly) continue
    for (const item of statement.importClause.namedBindings.elements) {
      const id = name(item.propertyName ?? item.name)
      if (item.isTypeOnly || !operations.has(id)) continue
      assert.ok(typeof sdk[id] === 'function' && publicSdk[id] === sdk[id], id)
      assert.ok(!bindings.has(name(item.name)), id)
      bindings.set(name(item.name), id)
    }
  }
  return bindings
}

function properties(object) {
  while (ts.isAsExpression(object) || ts.isParenthesizedExpression(object)) object = object.expression
  assert.ok(ts.isObjectLiteralExpression(object))
  const result = new Map()
  for (const property of object.properties) {
    assert.ok(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
    const key = name(property.name)
    assert.ok(!result.has(key) && !property.objectAssignmentInitializer, key)
    result.set(key, property.initializer ?? property.name)
  }
  return result
}

// Optional query spreads must be unable to override client, URL or path.
function requestOptions(options) {
  assert.ok(ts.isObjectLiteralExpression(options))
  const fixed = new Map()
  let queryGuard
  for (const p of options.properties) {
    if (ts.isSpreadAssignment(p)) {
      const expr = p.expression
      assert.ok(ts.isParenthesizedExpression(expr))
      const choice = expr.expression
      if (ts.isConditionalExpression(choice)) {
        assert.equal(properties(choice.whenFalse).size, 0)
      } else {
        assert.ok(ts.isBinaryExpression(choice) && choice.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
        assert.ok(ts.isBinaryExpression(choice.left) && choice.left.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken)
      }
      const branch = ts.isConditionalExpression(choice) ? choice.whenTrue : choice.right
      const fields = properties(branch)
      assert.deepEqual([...fields.keys()], ['query'])
      assert.ok(!fixed.has('query'))
      fixed.set('query', fields.get('query'))
      queryGuard = ts.isConditionalExpression(choice) ? choice.condition : choice.left
      continue
    }
    assert.ok(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))
    const key = name(p.name)
    assert.ok(['client', 'path', 'query', 'body', 'headers', 'signal', 'redirect'].includes(key) && !fixed.has(key), key)
    fixed.set(key, p.initializer ?? p.name)
  }
  assert.equal(field(fixed.get('client'), 'heyClient').kind, ts.SyntaxKind.ThisKeyword)
  return { fixed, queryGuard, projection: fixed.has('path') ? properties(fixed.get('path')) : new Map() }
}

function origins(method, operation, projection) {
  if (method.parameters[0]?.name.text === 'project') assert.ok(operation.includes('/projects/{name}'), operation)
  const segments = operation.split('/')
  const placeholders = segments.filter(part => part.startsWith('{'))
  assert.equal(projection.size, placeholders.length, operation)
  return Object.fromEntries(placeholders.map((part, index) => {
    const key = part.slice(1, -1)
    const parameter = method.parameters[index]
    assert.ok(parameter && !parameter.initializer && !parameter.questionToken && !parameter.dotDotDotToken, operation)
    assert.ok([ts.SyntaxKind.StringKeyword, ts.SyntaxKind.NumberKeyword].includes(parameter.type.kind), operation)
    const symbol = name(parameter.name)
    const parent = segments[segments.indexOf(part) - 1]
    const alias = key === 'id' ? idAliases.get(parent) : key === 'name' && parent === 'projects' ? 'project' : undefined
    assert.ok(symbol === key || symbol === alias, operation + ' argument ' + symbol)
    assert.ok(projection.has(key) && name(projection.get(key)) === symbol, operation + ' ' + key)
    return [key, index]
  }))
}

// The invocation must be reached directly, or as the first action of a
// try block. Permit query setup and response readers around that boundary.
function primary(invoke, method) {
  let expr = invoke
  const awaited = ts.isAwaitExpression(expr.parent)
  if (awaited) expr = expr.parent
  if (ts.isCallExpression(expr.parent)) {
    assert.ok(awaited && argument(expr.parent) === expr)
    const reader = expr.parent.expression
    assert.ok(ts.isIdentifier(reader) || ts.isIdentifier(field(reader, 'parse')))
    expr = expr.parent
  }
  if (ts.isBinaryExpression(expr.parent)) {
    assert.ok(awaited && ts.isIdentifier(expr.parent.left) && expr.parent.right === expr &&
      expr.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    expr = expr.parent
  }
  let statement = expr.parent
  if (ts.isVariableDeclaration(statement)) {
    assert.ok(statement.initializer === expr && statement.parent.declarations.length === 1)
    statement = statement.parent.parent
  } else {
    assert.ok(ts.isReturnStatement(statement) || ts.isExpressionStatement(statement))
  }
  assert.ok(awaited || ts.isReturnStatement(statement))
  if (ts.isTryStatement(statement.parent.parent)) {
    assert.ok(statement.parent.statements[0] === statement && statement.parent.parent.tryBlock === statement.parent)
    statement = statement.parent.parent
  }
  assert.ok(statement.parent === method.body, name(method.name))
  return method.body.statements.slice(0, method.body.statements.indexOf(statement))
}

// Only a parameter declaration and its projection may use the symbol. This
// rejects reassignments, aliases, local rebinding and shadowed SDK imports.
function preserve(method, bindings, call, invoke, client, projection) {
  const uses = new Set([call.expression, ...projection.values()])
  const symbols = new Set([...uses].map(name))
  for (const parameter of method.parameters.slice(0, projection.size)) uses.add(parameter.name)
  const fallback = new Set(['getAnalyticsMetrics', 'getAnalyticsGaps', 'getAnalyticsSources'])
  const preflightReads = new Map([
    ['triggerRun', 'requireReviewField'],
    ['triggerSiteAudit', 'requireReviewField'],
    ['gaConnect', 'requireGaRevisionSupport'],
    ['gaDisconnect', 'requireGaRevisionSupport'],
    ['webAnalyticsDisconnect', 'webAnalyticsStatus'],
  ])
  function visit(node) {
    const parent = node.parent
    if (node.kind === ts.SyntaxKind.ThisKeyword && parent !== invoke.expression && parent !== client) {
      assert.ok(ts.isPropertyAccessExpression(parent) && ts.isCallExpression(parent.parent) && parent.parent.expression === parent)
      const helper = name(parent.name)
      if (helper === 'measurementDraftMutationHeaders') {
        // Header helper reads non-path arguments only.
      } else if (preflightReads.get(name(method.name)) === helper) {
        if (helper !== 'requireReviewField') {
          const project = parent.parent.arguments[0]
          assert.equal(name(project), 'project')
          uses.add(project)
        }
      } else {
        assert.ok(name(method.name) === 'getAnalyticsReport' && fallback.delete(helper))
        const project = parent.parent.arguments[0]
        assert.equal(name(project), 'project')
        uses.add(project)
      }
    }
    if (ts.isIdentifier(node) && !uses.has(node)) {
      const key = parent.name === node && (ts.isPropertyAssignment(parent) || ts.isPropertySignatureDeclaration(parent))
      const webAnalyticsCheck = name(method.name) === 'webAnalyticsDisconnect' && node.text === 'provider' && (
        (ts.isPropertyAccessExpression(parent) && parent.name === node)
        || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && parent.right === node)
        || (ts.isShorthandPropertyAssignment(parent) && parent.name === node)
      )
      assert.ok(key || webAnalyticsCheck || (!symbols.has(node.text) && !bindings.has(node.text) && node.text !== 'eval'),
        name(method.name) + ' unexpected reference to ' + node.text)
    }
    node.forEachChild(visit)
  }
  for (const parameter of method.parameters) visit(parameter)
  visit(method.body)
}

function dispatch(method, bindings, operations, inputs, tree) {
  const calls = []
  function visit(node) {
    if (ts.isCallExpression(node) && bindings.has(node.expression.text)) calls.push(node)
    node.forEachChild(visit)
  }
  visit(method)
  assert.equal(calls.length, 1, name(method.name))
  const [call] = calls
  const operationId = bindings.get(name(call.expression))
  const operation = operations.get(operationId)
  const closure = call.parent
  assert.ok(ts.isArrowFunction(closure) && !closure.parameters.length && !closure.modifiers?.length && closure.body === call)
  const invoke = closure.parent
  assert.ok(argument(invoke) === closure)
  assert.equal(field(invoke.expression, 'invoke').kind, ts.SyntaxKind.ThisKeyword)
  const prior = primary(invoke, method)
  const { fixed, projection, queryGuard } = requestOptions(argument(call))
  const path = origins(method, operation, projection)
  preserve(method, bindings, call, invoke, fixed.get('client'), projection)
  verifyInputs(method, projection.size, fixed, queryGuard, prior, inputs.get(operation))
  return { operationId, operation, path, start: closure.getStart(tree) }
}

export function verifyClient(catalog) {
  const result = new Map()
  const callbacks = []
  const used = new Set()
  let operations
  for (const { tree, rule } of proofSources([{ file: generatedFile }, { file: clientFile }])) {
    if (rule.file === generatedFile) {
      operations = generatedOperations(tree)
      if (catalog !== undefined) assert.deepEqual(operations, catalog)
      continue
    }
    const bindings = imports(tree, operations)
    const classes = tree.statements.filter(s => ts.isClassDeclaration(s) && s.name?.text === 'ApiClient')
    assert.equal(classes.length, 1)
    assert.ok(classes[0].modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
    const inputs = inputContracts(tree, classes[0])
    for (const method of classes[0].members.filter(ts.isMethodDeclaration)) {
      const key = name(method.name)
      if (indirect.has(key)) continue
      assert.ok(method.body && !method.asteriskToken && !result.has(key), key)
      assert.ok(method.modifiers?.every(m => m.kind === ts.SyntaxKind.AsyncKeyword || m.kind === ts.SyntaxKind.PublicKeyword), key)
      const line = tree.getLineAndCharacterOfPosition(method.getStart(tree)).line + 1
      try {
        const { start, ...entry } = dispatch(method, bindings, operations, inputs, tree)
        callbacks.push({ file: clientFile, start })
        assert.ok(!used.has(entry.operationId), 'Shared dispatch ' + entry.operationId)
        used.add(entry.operationId)
        result.set(key, { ...entry, line })
      } catch (error) {
        throw new Error(clientFile + ':' + line + ' ApiClient.' + key, { cause: error })
      }
    }
    for (const id of bindings.values()) {
      if (!used.has(id)) {
        const operation = operations.get(id)
        assert.ok(operation === 'GET /api/v1/doctor' || operation === 'GET /api/v1/projects/{name}/doctor'
          || operation === 'GET /api/v1/openapi.json',
          'No checked dispatch for ' + id)
      }
    }
  }
  assert.ok(result.size, 'Empty ApiClient')
  return { clients: result, operations, callbacks }
}
