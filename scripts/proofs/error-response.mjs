// Classify ordinary Error objects with independently present integer HTTP
// fields. The marker recognizer is arbitrary. The contracts proof owns
// AppError serialization and providerRateLimited, httpRules owns the exact
// mapping of a client status to its wire code.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { httpRules } from './http.mjs'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, method, name } from './syntax.mjs'

const source = 'packages/api-routes/src/error-response.ts'
const entry = 'packages/api-routes/src/index.ts'
const choose = (test, yes, no) => `(ite ${test} ${yes} ${no})`
const client = status => `(and (<= 400 ${status}) (< ${status} 500))`

function imported(tree, from, ...ids) {
  for (const id of ids) {
    assert.equal(declarations(tree).get(id), 1, id)
    assert.ok(tree.statements.some(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === from
      && !s.importClause.isTypeOnly && s.importClause.namedBindings?.elements?.some(p =>
        !p.propertyName && !p.isTypeOnly && p.name.text === id)), id)
  }
}

function parameters(fn, args) {
  assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
  assert.deepEqual(fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken)
    return name(p.name)
  }), args)
}

function fields(node, ...keys) {
  assert.ok(ts.isObjectLiteralExpression(node))
  const entries = node.properties.map(p => {
    if (ts.isPropertyAssignment(p)) return [name(p.name), p.initializer]
    assert.ok(ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer)
    return [name(p.name), p.name]
  })
  assert.deepEqual(entries.map(([k]) => k).sort(), keys.sort())
  return Object.fromEntries(entries)
}

function read(statement, key) {
  const [id, value] = declaration(statement)
  assert.equal(id, key)
  return value
}

function returned(statement) {
  assert.ok(ts.isReturnStatement(statement))
  return statement.expression
}

function branch(statement, count) {
  assert.ok(ts.isIfStatement(statement) && !statement.elseStatement && ts.isBlock(statement.thenStatement))
  const body = statement.thenStatement.statements
  assert.equal(body.length, count)
  return body
}

function statusField(statement, key) {
  const property = read(statement, key)
  assert.ok(ts.isPropertyAccessExpression(property) && !property.questionDotToken)
  assert.equal(name(property.name), key)
  let object = property.expression
  while (ts.isAsExpression(object) || ts.isParenthesizedExpression(object)) object = object.expression
  assert.equal(name(object), 'error')
}

// In a status selection each arm must return exactly the field whose type
// it just checked. Keep the null tag separate from a present numeric zero.
function select(node, allowed) {
  if (node.kind === ts.SyntaxKind.NullKeyword) return { present: 'false', value: '0' }
  if (ts.isNumericLiteral(node)) {
    assert.match(node.text, /^\d{3}$/)
    return { present: 'true', value: node.text }
  }
  assert.ok(ts.isConditionalExpression(node))
  const test = node.condition
  assert.ok(ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
  assert.ok(ts.isTypeOfExpression(test.left) && ts.isStringLiteral(test.right) && test.right.text === 'number')
  const key = test.left.expression.getText()
  assert.ok(allowed.includes(key) && key === node.whenTrue.getText())
  const [has, value] = key.endsWith('statusCode') ? ['hasCode', 'statusCode'] : ['hasStatus', 'status']
  const other = select(node.whenFalse, allowed)
  return { present: `(or ${has} ${other.present})`, value: choose(has, value, other.value) }
}

function guard(node, atoms, upstream) {
  if (ts.isParenthesizedExpression(node)) return guard(node.expression, atoms, upstream)
  if (Object.hasOwn(atoms, node.getText())) return atoms[node.getText()]
  assert.ok(ts.isBinaryExpression(node), node.getText())
  const op = node.operatorToken.getText()
  if (op === '&&' || op === '||') {
    return `(${op === '&&' ? 'and' : 'or'} ${guard(node.left, atoms, upstream)} ${guard(node.right, atoms, upstream)})`
  }
  assert.ok(upstream && name(node.left) === 'upstreamStatus' && ts.isNumericLiteral(node.right))
  assert.match(node.right.text, /^\d{3}$/)
  // For a positive literal, JS comparisons against null use zero and
  // strict equality with null is always false.
  assert.ok(['<', '>=', '==='].includes(op))
  return `(${op === '===' ? '=' : op} ${upstream} ${node.right.text})`
}

function result(statement, owner) {
  const { statusCode, unexpected, body } = fields(returned(statement), 'body', 'statusCode', 'unexpected')
  assert.ok([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(unexpected.kind))
  if (owner === 'error' || owner === 'limited') {
    method(body, owner, 'toJSON', 0)
    assert.equal(statusCode.getText(), owner + '.statusCode')
  } else {
    const { code, message } = fields(fields(body, 'error').error, 'code', 'message')
    if (owner === 'client') {
      assert.equal(name(statusCode), 'httpStatus')
      assert.equal(name(code), 'code')
      assert.equal(message.getText(), 'error.message')
    } else {
      assert.ok(ts.isNumericLiteral(statusCode) && statusCode.text === '500')
      assert.ok(ts.isStringLiteral(code) && code.text === 'INTERNAL_ERROR')
      assert.ok(ts.isStringLiteral(message) && message.text === 'An unexpected error occurred')
    }
  }
  return { envelope: '"' + owner + '"', log: unexpected.getText() }
}

function classifier(tree, sites) {
  imported(tree, '@canonry/canonry-contracts', 'AppError', 'providerRateLimited', 'isRateLimitError')
  imported(tree, '@canonry/canonry-integration-google', 'GoogleAuthError')
  imported(tree, '@canonry/canonry-integration-wordpress', 'WordpressApiError')
  assert.equal(declarations(tree).get('clientErrorCode'), 1)
  assert.ok(httpRules.some(rule => rule.file === source && rule.name === 'clientErrorCode'))
  function body(id, count) {
    assert.equal(declarations(tree).get(id), 1)
    const fn = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name.text === id)
    parameters(fn, ['error'])
    sites.push({ file: source, start: fn.getStart() })
    assert.equal(fn.body.statements.length, count)
    return fn.body.statements
  }
  const [provider, raw, other] = body('upstreamStatusOf', 3)
  statusField(raw, 'status')
  const special = guard(provider.expression, {
    'error instanceof GoogleAuthError': 'google', 'error instanceof WordpressApiError': 'wordpress',
  })
  const a = select(returned(branch(provider, 1)[0]), ['error.statusCode'])
  const b = select(returned(other), ['status'])
  const present = choose(special, a.present, b.present)
  const upstream = choose(special, a.value, b.value)

  const [typed, origin, throttle, codeField, statusFieldRead, http, classify, known, fallback] = body('errorResponseFor', 9)
  const app = guard(typed.expression, { 'error instanceof AppError': 'app' })
  const passthrough = result(branch(typed, 1)[0], 'error')
  assert.equal(name(call(read(origin, 'upstreamStatus'), 'upstreamStatusOf', 1)[0]), 'error')
  const limited = guard(throttle.expression, {
    'upstreamStatus !== null': present, 'isRateLimitError(error)': 'marker',
  }, upstream)
  const [factory, report] = branch(throttle, 2)
  const [message, details] = call(read(factory, 'limited'), 'providerRateLimited', 2)
  assert.equal(message.getText(), 'error.message')
  assert.equal(name(fields(details, 'upstreamStatus').upstreamStatus), 'upstreamStatus')
  const retriable = result(report, 'limited')

  statusField(codeField, 'statusCode')
  statusField(statusFieldRead, 'status')
  const chosen = select(read(http, 'httpStatus'), ['status', 'statusCode'])
  assert.equal(name(call(read(classify, 'code'), 'clientErrorCode', 1)[0]), 'httpStatus')
  const forward = guard(known.expression, { 'code !== null': client(chosen.value) })
  const visible = result(branch(known, 1)[0], 'client')
  const safe = result(fallback, 'safe')
  const outcome = key => choose(app, passthrough[key], choose(limited, retriable[key], choose(forward, visible[key], safe[key])))

  const variables = {
    google: 'Bool', wordpress: 'Bool', app: 'Bool', marker: 'Bool',
    hasCode: 'Bool', hasStatus: 'Bool', statusCode: 'Int', status: 'Int',
  }
  const external = '(ite (or wordpress google) (ite hasCode statusCode 0) (ite hasStatus status 0))'
  const retry = `(or (= ${external} 429) (and marker ${client(external)}))`
  const local = '(ite hasCode statusCode (ite hasStatus status 500))'
  const expected = choose('app', '"error"', choose(retry, '"limited"', choose(client(local), '"client"', '"safe"')))
  return [
    ['provider status presence', present, '(ite (or wordpress google) hasCode hasStatus)'],
    ['provider status', upstream, external],
    ['fallback status', chosen.value, local],
    ['fallback resolved', chosen.present, 'true'],
    ['envelope and status source', outcome('envelope'), expected],
    ['unexpected logging', outcome('log'), `(= ${expected} "safe")`],
  ].map(([label, actual, expected]) => ({ name: 'HTTP error ' + label, variables, actual, expected }))
}

function handler(tree, sites) {
  imported(tree, './error-response.js', 'errorResponseFor')
  const plugin = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name.text === 'apiRoutes')
  assert.equal(name(plugin.parameters[0].name), 'app')
  const registrations = plugin.body.statements.filter(s => ts.isExpressionStatement(s)
    && ts.isCallExpression(s.expression) && s.expression.expression.getText() === 'app.setErrorHandler')
  assert.equal(registrations.length, 1)
  const [fn] = method(registrations[0].expression, 'app', 'setErrorHandler', 1)
  assert.ok(ts.isArrowFunction(fn) && ts.isBlock(fn.body))
  parameters(fn, ['error', '_request', 'reply'])
  sites.push({ file: entry, start: fn.getStart() })
  const steps = fn.body.statements
  assert.equal(steps.length, 3)
  const response = read(steps[0], 'response')
  assert.equal(name(call(response, 'errorResponseFor', 1)[0]), 'error')
  assert.ok(ts.isIfStatement(steps[1]) && !steps[1].elseStatement)
  assert.equal(steps[1].expression.getText(), 'response.unexpected')
  assert.equal(steps[1].thenStatement.getText(), 'app.log.error(error)')
  const send = returned(steps[2])
  assert.ok(ts.isCallExpression(send) && !send.questionDotToken)
  assert.ok(ts.isPropertyAccessExpression(send.expression) && !send.expression.questionDotToken)
  assert.equal(name(send.expression.name), 'send')
  assert.equal(method(send.expression.expression, 'reply', 'status', 1)[0].getText(), 'response.statusCode')
  assert.deepEqual(send.arguments.map(a => a.getText()), ['response.body'])
}

function extract() {
  const sites = []
  let claims
  for (const { tree, rule } of proofSources([{ file: source }, { file: entry }])) {
    if (rule.file === source) claims = classifier(tree, sites)
    else handler(tree, sites)
  }
  return { claims, sites }
}

export const responseClaims = () => extract().claims
export const responseSites = () => extract().sites
