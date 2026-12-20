// Finite interpretation of the MCP wire projections. The only observations
// allowed on a payload are JS kind, presence, class and named fields. A JSON
// encoding is a constructor, so two encodings agree only for the same input.
// Assume ordinary JSON data, distinct error classes and standard built-ins.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { call, declarations, name } from './syntax.mjs'

const file = 'packages/canonry/src/mcp/results.ts'
const encoding = Symbol('JSON.stringify')
const encoded = value => ({ [encoding]: value })
const code = Symbol('code')
const message = Symbol('message')
const path = Symbol('path')
const otherPath = Symbol('other path')
const tag = Symbol('error class')
const details = { opaque: Symbol('details') }
const json = Symbol('json')
const strings = new Set([code, message, path, otherPath])

// Only the first issue can influence the summary. map(String).join and
// map(formatZodIssue) preserve arbitrary path segments and issue positions.
function project(functions, id, input) {
  const fn = functions.get(id)
  const scope = new Map([['undefined', undefined], [name(fn.parameters[0].name), input]])
  function read(n) {
    if (ts.isAsExpression(n) || ts.isParenthesizedExpression(n)) return read(n.expression)
    if (ts.isIdentifier(n)) {
      assert.ok(scope.has(n.text), n.text)
      return scope.get(n.text)
    }
    if (ts.isStringLiteral(n)) return n.text
    if (n.kind === ts.SyntaxKind.TrueKeyword) return true
    if (n.kind === ts.SyntaxKind.FalseKeyword) return false
    if (n.kind === ts.SyntaxKind.NullKeyword) return null
    if (ts.isArrayLiteralExpression(n)) return n.elements.map(read)
    if (ts.isObjectLiteralExpression(n)) {
      const object = {}
      for (const p of n.properties) {
        if (ts.isSpreadAssignment(p)) {
          const expr = ts.isParenthesizedExpression(p.expression) ? p.expression.expression : p.expression
          assert.ok(ts.isConditionalExpression(expr) && ts.isObjectLiteralExpression(expr.whenTrue) && ts.isObjectLiteralExpression(expr.whenFalse))
          Object.assign(object, read(p.expression))
        } else {
          assert.ok(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer))
          const key = name(p.name)
          assert.notEqual(key, '__proto__')
          object[key] = read(p.initializer ?? p.name)
        }
      }
      return object
    }
    if (ts.isElementAccessExpression(n)) {
      assert.equal(id, 'zodErrorMessage')
      assert.ok(!n.questionDotToken && ts.isNumericLiteral(n.argumentExpression) && n.argumentExpression.text === '0')
      return read(n.expression)[0]
    }
    if (ts.isPropertyAccessExpression(n)) {
      const key = name(n.name)
      const permissions = {
        hasErrorEnvelope: ['error'],
        toCanonryErrorEnvelope: ['error', 'code', 'message', 'details', 'issues'],
        zodErrorMessage: ['issues', 'message', 'path'],
        formatZodIssue: ['message', 'path'],
      }
      assert.ok(!n.questionDotToken && permissions[id]?.includes(key))
      const base = ts.isParenthesizedExpression(n.expression) ? n.expression.expression : n.expression
      const ref = name(ts.isAsExpression(base) ? base.expression : base)
      assert.ok(ref === fn.parameters[0].name.text || (id === 'zodErrorMessage' && ref === 'first'))
      return read(n.expression)[key]
    }
    if (ts.isTypeOfExpression(n)) {
      const value = read(n.expression)
      return strings.has(value) ? 'string' : typeof value
    }
    if (ts.isConditionalExpression(n)) return read(n.condition) ? read(n.whenTrue) : read(n.whenFalse)
    if (ts.isPrefixUnaryExpression(n)) {
      assert.equal(n.operator, ts.SyntaxKind.ExclamationToken)
      return !read(n.operand)
    }
    if (ts.isBinaryExpression(n)) {
      const left = read(n.left)
      const op = n.operatorToken.getText()
      if (op === '||') return left || read(n.right)
      if (op === '&&') return left && read(n.right)
      if (op === 'instanceof') {
        const kind = name(n.right)
        assert.ok(['ZodError', 'CliError', 'Error'].includes(kind))
        return left?.[tag] === kind || (kind === 'Error' && !!left?.[tag])
      }
      if (op === 'in') {
        assert.equal(left, 'error')
        return left in read(n.right)
      }
      assert.ok(op === '===' || op === '!==')
      const right = read(n.right)
      assert.ok(n.right.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(n.right) && n.right.text === 'undefined')
        || (ts.isTypeOfExpression(n.left) && ts.isStringLiteral(n.right) && ['object', 'string'].includes(right)))
      return (left === right) === (op === '===')
    }
    if (ts.isTemplateExpression(n)) return [n.head.text, ...n.templateSpans.flatMap(s => [read(s.expression), s.literal.text])]
    assert.ok(ts.isCallExpression(n) && !n.questionDotToken && n.arguments.length === 1)
    const [arg] = n.arguments
    if (ts.isIdentifier(n.expression)) {
      const callee = name(n.expression)
      if (callee === 'Boolean') return Boolean(read(arg))
      assert.ok(functions.has(callee) && callee !== 'withToolErrors')
      return project(functions, callee, read(arg))
    }
    assert.ok(ts.isPropertyAccessExpression(n.expression) && !n.expression.questionDotToken)
    const owner = n.expression.expression
    switch (name(n.expression.name)) {
      case 'stringify':
        assert.equal(name(owner), 'JSON')
        return encoded(read(arg))
      case 'isArray':
        assert.equal(name(owner), 'Array')
        return Array.isArray(read(arg))
      case 'map': {
        const items = read(owner)
        if (name(arg) === 'String') return { segments: items }
        assert.equal(name(arg), 'formatZodIssue')
        return items.map(item => project(functions, 'formatZodIssue', item))
      }
      case 'join': {
        assert.equal(read(arg), '.')
        const { segments } = read(owner)
        // The raw array is truthy even when the joined path is empty.
        // Nonempty joined strings retain their distinct source identity.
        assert.ok(Array.isArray(segments) && segments.length <= 1)
        const joined = segments[0] ?? ''
        assert.ok(joined === path || joined === otherPath || joined === '')
        return joined
      }
      default: assert.fail('Unmodeled result operation')
    }
  }
  function run(block) {
    for (const stmt of block.statements) {
      if (ts.isReturnStatement(stmt)) return read(stmt.expression)
      if (ts.isIfStatement(stmt)) {
        assert.ok(!stmt.elseStatement)
        if (read(stmt.expression)) {
          if (ts.isBlock(stmt.thenStatement)) return run(stmt.thenStatement)
          assert.ok(ts.isReturnStatement(stmt.thenStatement))
          return read(stmt.thenStatement.expression)
        }
        continue
      }
      assert.ok(ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Const))
      for (const item of stmt.declarationList.declarations) {
        const value = read(item.initializer)
        if (ts.isIdentifier(item.name)) scope.set(name(item.name), value)
        else {
          assert.ok(id === 'toCanonryErrorEnvelope' && ts.isObjectBindingPattern(item.name))
          for (const field of item.name.elements) {
            assert.ok(!field.dotDotDotToken && !field.initializer)
            scope.set(name(field.name), value[name(field.propertyName ?? field.name)])
          }
        }
      }
    }
    assert.fail('Missing result for ' + id)
  }
  return run(fn.body)
}

function outcome(block, fn) {
  assert.equal(block.statements.length, 1)
  const [result] = block.statements
  assert.ok(ts.isReturnStatement(result))
  return call(result.expression, fn, 1)[0]
}

function wire(fns) {
  const wrapper = fns.get('withToolErrors')
  const [attempt] = wrapper.body.statements
  assert.ok(wrapper.body.statements.length === 1 && ts.isTryStatement(attempt) && !attempt.finallyBlock)
  const success = outcome(attempt.tryBlock, 'jsonToolResult')
  assert.ok(ts.isAwaitExpression(success))
  call(success.expression, name(wrapper.parameters[0].name), 0)
  const failure = outcome(attempt.catchClause.block, 'errorToolResult')
  assert.equal(name(failure), name(attempt.catchClause.variableDeclaration.name))

  const content = value => [{ type: 'text', text: encoded(value) }]
  const dto = { opaque: json }
  const array = [json]
  for (const [input, structuredContent, payload = input] of [
    [undefined, { ok: true }, { ok: true }], [dto, dto], [array, { items: array }],
    ...[null, false, true, 0, 1, '', message].map(value => [value, { value }]),
  ]) {
    assert.deepEqual(project(fns, 'jsonToolResult', input), { structuredContent, content: content(payload) })
  }
  function refusal(input, error) {
    const envelope = { error }
    assert.deepEqual(project(fns, 'errorToolResult', input), {
      isError: true, structuredContent: envelope, content: content(envelope),
    })
  }
  for (const extra of [{}, { details }]) {
    refusal({ [tag]: 'CliError', code, message, ...extra }, { code, message, ...extra })
  }
  for (const c of [code, '', undefined, 0]) for (const m of [message, '', undefined, false]) {
    for (const extra of [{}, { details }, { details: null }, { details: false }]) {
      refusal({ error: { code: c, message: m, ...extra } }, {
        code: c === code || c === '' ? c : 'API_ERROR',
        message: m === message || m === '' ? m : 'Canonry API error', ...extra,
      })
    }
  }
  refusal({ error: [] }, { code: 'API_ERROR', message: 'Canonry API error' })
  for (const input of [undefined, false, true, null, message, {}, { error: null }, { error: 1 }]) {
    refusal(input, { code: 'MCP_TOOL_ERROR', message: 'Unknown MCP tool error' })
  }
  refusal({ [tag]: 'Error', message }, { code: 'MCP_TOOL_ERROR', message })
  const other = Symbol('other message')
  for (const [raw, joined] of [[undefined, undefined], [[], ''], [[''], ''], [[path], path]]) {
    const issues = raw === undefined ? [] : [{ path: raw, message, code }, { path: [otherPath], message: other, code }]
    refusal({ [tag]: 'ZodError', issues }, {
      code: 'VALIDATION_ERROR',
      details: { issues: raw === undefined ? [] : [{ path: joined, message }, { path: otherPath, message: other }] },
      message: raw === undefined ? 'Input validation failed' : joined === '' ? message : ['', path, ': ', message, ''],
    })
  }
}

export function resultSites() {
  for (const { tree } of proofSources([{ file }])) {
    const bindings = declarations(tree)
    for (const id of ['Array', 'JSON', 'String', 'Boolean', 'Error', 'undefined']) assert.ok(!bindings.has(id), id)
    for (const [id, source] of [['CliError', '../cli-error.js'], ['ZodError', 'zod']]) {
      assert.equal(bindings.get(id), 1)
      assert.ok(tree.statements.some(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === source &&
        !s.importClause.isTypeOnly && s.importClause.namedBindings?.elements?.some(p => !p.propertyName && !p.isTypeOnly && p.name.text === id)))
    }
    const fns = new Map()
    for (const fn of tree.statements.filter(ts.isFunctionDeclaration)) {
      const id = name(fn.name)
      assert.equal(bindings.get(id), 1, id)
      assert.ok(fn.parameters.length === 1 && !fn.parameters[0].initializer && !fn.parameters[0].dotDotDotToken)
      assert.ok(!fn.asteriskToken && !!fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) === (id === 'withToolErrors'))
      fns.set(id, fn)
    }
    const sites = new Map()
    wire({
      has: id => fns.has(id),
      get(id) {
        const fn = fns.get(id)
        sites.set(id, { file, start: fn.getStart() })
        return fn
      },
    })
    assert.equal(sites.size, fns.size, 'Unmodeled MCP result projection')
    return [...sites.values()]
  }
}
