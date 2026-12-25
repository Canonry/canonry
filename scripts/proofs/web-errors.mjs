// The generated client either returns data, an error body, or a transport
// failure. Preserve the originating value even if the others are present.
// Browser fetch, JSON parsing and class identity are runtime assumptions.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { isUnanswered } from '../../apps/web/src/lib/extract-error-message.ts'
import { asRecord as exported } from '../../packages/contracts/src/index.ts'
import { asRecord } from '../../packages/contracts/src/record.ts'
import { errorFields, errorMethods } from './error-fields.mjs'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, name } from './syntax.mjs'

const api = 'apps/web/src/api.ts'
const decoder = 'apps/web/src/lib/extract-error-message.ts'

function params(fn, args) {
  assert.ok(!fn.asteriskToken)
  assert.deepEqual(fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken)
    return name(p.name)
  }), args)
}

function guard(node, allowStatus = false) {
  if (ts.isParenthesizedExpression(node)) return guard(node.expression)
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return '(not ' + guard(node.operand) + ')'
  if (node.getText() === 'result.response') return 'response'
  assert.ok(ts.isBinaryExpression(node))
  const op = node.operatorToken.getText()
  if (op === '&&' || op === '||') return '(' + (op === '&&' ? 'and' : 'or') + ' ' + guard(node.left) + ' ' + guard(node.right) + ')'
  if (allowStatus && node.left.getText() === 'result.response.status') {
    assert.ok(ts.isNumericLiteral(node.right) && /^\d{3}$/.test(node.right.text))
    assert.equal(op, '===')
    return '(= status ' + node.right.text + ')'
  }
  assert.equal(node.left.getText(), 'result.error')
  if (op === 'instanceof') {
    assert.equal(name(node.right), 'Error')
    return '(= kind 2)'
  }
  assert.ok(op === '!==' || op === '===')
  assert.ok(['undefined', 'null'].includes(node.right.getText()))
  return '(' + (op === '!==' ? 'distinct' : '=') + ' kind ' + (node.right.kind === ts.SyntaxKind.NullKeyword ? 1 : 0) + ')'
}

function action(statement) {
  if (ts.isBlock(statement)) {
    assert.equal(statement.statements.length, 1)
    return action(statement.statements[0])
  }
  if (ts.isReturnStatement(statement)) {
    const value = unwrap(statement.expression).getText()
    assert.ok(['undefined', 'result.data'].includes(value))
    return value === 'undefined' ? '"empty"' : '"data"'
  }
  assert.ok(ts.isThrowStatement(statement))
  const expr = statement.expression
  if (ts.isCallExpression(expr)) {
    assert.deepEqual(call(expr, 'responseError', 2).map(n => n.getText()), ['result.response', 'result.error'])
    return '"http"'
  }
  assert.ok(ts.isBinaryExpression(expr) && expr.operatorToken.getText() === '??')
  assert.equal(expr.left.getText(), 'result.error')
  assert.ok(ts.isNewExpression(expr.right) && name(expr.right.expression) === 'Error')
  assert.ok(expr.right.arguments.length === 1 && ts.isStringLiteral(expr.right.arguments[0]) && expr.right.arguments[0].text)
  return '(ite (or (= kind 0) (= kind 1)) "missing" "original")'
}

function dispatch(fn) {
  params(fn, ['call'])
  assert.ok(fn.modifiers.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
  const [start, ...branches] = fn.body.statements
  const [result, task] = declaration(start)
  assert.ok(result === 'result' && ts.isAwaitExpression(task))
  call(task.expression, 'call', 0)
  let actual = action(branches.pop())
  for (const stmt of branches.reverse()) {
    assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement)
    const test = guard(stmt.expression, true)
    actual = '(ite ' + test + ' ' + action(stmt.thenStatement) + ' ' + actual + ')'
    // An unguarded status read throws before either outcome can be observed.
    if (test.includes('status')) actual = '(ite response ' + actual + ' "invalid")'
  }
  // kind 0 is undefined, 1 null, 2 an Error, all other integers are
  // wire bodies. Status remains an arbitrary integer throughout.
  return {
    name: 'Dashboard SDK rejection, empty response and data precedence',
    variables: { kind: 'Int', response: 'Bool', status: 'Int' },
    actual,
    expected: `(ite (= kind 2) "original"
      (ite (or (= kind 0) (= kind 1))
        (ite response (ite (= status 204) "empty" "data") "missing")
        (ite response "http" "original")))`,
  }
}

function unwrap(n) {
  return ts.isAsExpression(n) || ts.isParenthesizedExpression(n) ? unwrap(n.expression) : n
}

function returned(n) {
  assert.ok(ts.isReturnStatement(n))
  return unwrap(n.expression)
}

// Validate each projection from the response and decoded failure through
// the Error subclass, including its default when the server omits the code.
function bind(fn, ctor) {
  params(fn, ['response', 'body'])
  const [init, end] = fn.body.statements
  assert.equal(fn.body.statements.length, 2)
  const [info, decode] = declaration(init)
  const [body, fallback] = call(decode, 'extractApiErrorInfo', 2)
  assert.equal(name(body), 'body')
  assert.ok(ts.isTemplateExpression(fallback))
  assert.deepEqual([fallback.head.text, ...fallback.templateSpans.flatMap(s => [s.expression.getText(), s.literal.text])],
    ['API ', 'response.status', ': ', 'response.statusText', ''])
  const error = returned(end)
  assert.ok(ts.isNewExpression(error) && name(error.expression) === 'ApiError')
  assert.deepEqual(error.arguments.map(n => unwrap(n).getText()), [info + '.message', 'response.status', info + '.code', info + '.details',
    "response.headers.get('retry-after') ?? undefined"])
  assert.ok(ts.isConstructorDeclaration(ctor))
  params(ctor, ['message', 'statusCode', 'code', 'details', 'retryAfter'])
  const message = Symbol('message')
  const statusCode = Symbol('status')
  const maybe = label => [undefined, Symbol(label)]
  for (const details of maybe('details')) for (const code of maybe('code')) for (const retryAfter of maybe('retry after')) {
    const args = { message, statusCode, details, code, retryAfter }
    function read(n) {
      if (ts.isStringLiteral(n)) return n.text
      if (ts.isBinaryExpression(n) && n.operatorToken.getText() === '??') return read(n.left) ?? read(n.right)
      assert.ok(Object.hasOwn(args, name(n)))
      return args[n.text]
    }
    assert.deepEqual(errorFields(ctor, read), { ...args, name: 'ApiError', code: code ?? 'UNKNOWN' })
  }
}

// What Chrome, Firefox and Safari call a request without an answer.
const UNANSWERED = ['Failed to fetch', 'Failed to fetch (canonry.example)', 'NetworkError when attempting to fetch resource.', 'Load failed']

// Symbolic JSON projections. The only observable distinctions are string,
// record, array, other primitive, nullish, and native Error. String contents
// and the contents of details stay opaque, even if the server echoes status.
const text = new Set()
function string(label) {
  const token = Symbol(label)
  text.add(token)
  return token
}

function interpret(fn, error, fallback) {
  const env = new Map([['undefined', undefined], ['error', error], ['fallback', fallback]])
  function read(n) {
    if (ts.isIdentifier(n)) {
      assert.ok(env.has(n.text), n.text)
      return env.get(n.text)
    }
    if (ts.isStringLiteral(n)) return n.text
    if (ts.isConditionalExpression(n)) return read(test(n.condition) ? n.whenTrue : n.whenFalse)
    if (ts.isBinaryExpression(n) && n.operatorToken.getText() === '??') return read(n.left) ?? read(n.right)
    if (ts.isBinaryExpression(n) && n.operatorToken.getText() === '||') {
      assert.ok(['inner', 'error', 'body.message', 'body.code'].includes(n.left.getText()))
      return read(n.left) || read(n.right)
    }
    if (ts.isPropertyAccessExpression(n)) {
      assert.ok(['outer.error', 'body.message', 'body.code', 'body.details'].includes(name(n.expression) + '.' + name(n.name)))
      const value = read(n.expression)
      assert.ok(n.questionDotToken || value != null)
      return value?.[n.name.text]
    }
    if (ts.isCallExpression(n)) {
      const id = name(n.expression)
      const [arg] = call(n, id, 1)
      const value = read(arg)
      if (id === 'String') {
        assert.ok(value == null || (typeof value !== 'object' && !text.has(value)))
        return ['stringify', value]
      }
      assert.equal(id, 'asRecord')
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
    }
    assert.ok(ts.isObjectLiteralExpression(n))
    const result = {}
    for (const p of n.properties) {
      assert.ok(ts.isPropertyAssignment(p))
      const key = name(p.name)
      assert.ok(['message', 'code', 'details'].includes(key) && !Object.hasOwn(result, key))
      result[key] = read(p.initializer)
    }
    return result
  }
  function test(n) {
    // The browsers' own words are strings of the runtime, so the production predicate reads them.
    if (ts.isCallExpression(n)) return isUnanswered(read(call(n, 'isUnanswered', 1)[0]))
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) {
      if (n.operand.getText() === 'Array.isArray(error)') return !Array.isArray(error)
      assert.equal(name(n.operand), 'body')
      return !read(n.operand)
    }
    assert.ok(ts.isBinaryExpression(n))
    const op = n.operatorToken.getText()
    if (op === '&&') return test(n.left) && test(n.right)
    if (op === 'instanceof') {
      assert.equal(name(n.left), 'error')
      assert.equal(name(n.right), 'Error')
      return error instanceof Error
    }
    assert.ok(op === '===' && ts.isTypeOfExpression(n.left) && ts.isStringLiteral(n.right) && n.right.text === 'string')
    const value = read(n.left.expression)
    return typeof value === 'string' || text.has(value)
  }
  for (const stmt of fn.body.statements) {
    if (ts.isReturnStatement(stmt)) return read(returned(stmt))
    if (ts.isIfStatement(stmt)) {
      assert.ok(!stmt.elseStatement)
      if (test(stmt.expression)) return read(returned(stmt.thenStatement))
    } else {
      const [key, init] = declaration(stmt)
      assert.ok(!env.has(key))
      env.set(key, read(init))
    }
  }
  assert.fail('Missing projection')
}

function decode(fn) {
  params(fn, ['error', 'fallback'])
  const plain = string('plain')
  const legacy = string('legacy')
  const conflict = { code: string('ignored code'), message: string('ignored message'), details: { other: true } }
  const valid = { reason: Symbol('opaque') }
  const invalid = [undefined, null, '', false, [], valid]
  const messages = [...invalid, string('message')]
  const codes = [...invalid, string('code')]
  const detailsValues = [...invalid, string('bad details')]
  for (const fallback of [undefined, string('HTTP fallback')]) {
    const check = (input, expected) => assert.deepEqual(interpret(fn, input, fallback), expected)
    const missing = fallback ?? 'Request failed'
    check(plain, { message: plain })
    check('', { message: missing })
    check({ error: '', ...conflict }, { message: missing })
    check({ error: legacy, ...conflict }, { message: legacy })
    for (const value of [undefined, null, false, 1]) check(value, { message: fallback ?? ['stringify', value] })
    check([], { message: missing, code: undefined, details: undefined })
    // No answer is said in Canonry's words. Every other error of the runtime, and the same words from a server, stay as they are.
    for (const words of UNANSWERED) check(new TypeError(words), { message: 'Canonry did not answer.' })
    for (const error of [new TypeError('Failed to fetch dynamically imported module: page.js'), new TypeError('x is not iterable'), new Error(UNANSWERED[0]), { message: UNANSWERED[0] }]) {
      check(error, { message: error.message, code: undefined, details: undefined })
    }
    for (const message of messages) for (const code of codes) for (const details of detailsValues) {
      const payload = { message, code, details }
      const expected = {
        message: text.has(message) ? message : missing,
        code: text.has(code) ? code : undefined,
        details: details === valid ? details : undefined,
      }
      check(payload, expected)
      check({ error: payload, ...conflict }, expected)
      check(Object.assign(Object.create(Error.prototype), payload, { error: conflict }), expected)
      check({ ...payload, error: [] }, expected)
    }
  }
}

function link(fn, field) {
  params(fn, ['error'])
  assert.equal(fn.body.statements.length, 1)
  const value = returned(fn.body.statements[0])
  assert.ok(ts.isPropertyAccessExpression(value) && !value.questionDotToken && name(value.name) === field)
  const [input, fallback] = call(value.expression, 'extractApiErrorInfo', field === 'details' ? 2 : 1)
  assert.equal(name(input), 'error')
  if (fallback) assert.ok(ts.isStringLiteral(fallback))
}

function extract() {
  // The dictionary proof verifies this asRecord implementation. The web
  // decoder must use that exact binding through the contracts barrel.
  assert.equal(exported, asRecord)
  const sites = []
  let claim
  for (const { tree, rule } of proofSources([{ file: decoder }, { file: api }])) {
    const { file } = rule
    const ids = declarations(tree)
    for (const key of ['undefined', 'String', 'Array', 'Error', 'TypeError']) assert.ok(!ids.has(key), key)
    function add(node) {
      sites.push({ file, start: node.getStart() })
      return node
    }
    function fn(id) {
      assert.equal(ids.get(id), 1, id)
      const node = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name.text === id)
      assert.ok(!node.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) || id === 'invokeWeb')
      return add(node)
    }
    if (file === decoder) {
      imported(tree, '@canonry/canonry-contracts', 'asRecord')
      decode(fn('extractApiErrorInfo'))
      link(fn('extractErrorMessage'), 'message')
    } else {
      imported(tree, './lib/extract-error-message.js', 'extractApiErrorInfo')
      assert.equal(ids.get('ApiError'), 1)
      const methods = errorMethods(tree.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'ApiError'))
      assert.equal(methods.length, 1)
      bind(fn('responseError'), add(methods[0]))
      link(fn('apiErrorDetails'), 'details')
      claim = dispatch(fn('invokeWeb'))
    }
  }
  return { sites, claim }
}

export const webErrorSites = () => extract().sites
export const webErrorClaims = () => [extract().claim]
