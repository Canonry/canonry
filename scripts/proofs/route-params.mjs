// The OpenAPI path contract ends at the server callback. Check the set of
// path keys it reads, including reads inside closures, independently of
// the Fastify type argument. This is a syntactic guarantee when reached,
// not a proof of registration, control flow or use after extraction.
import assert from 'node:assert/strict'
import { globSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { MEASUREMENT_DRAFT_ACTIONS } from '../../packages/api-routes/src/measurement-draft-actions.ts'
import { AGENT_READINESS_PATH_SEGMENTS } from '../../packages/contracts/src/technical-aeo.ts'
import { document } from './document.mjs'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, method, name } from './syntax.mjs'

function visit(node, inspect) {
  inspect(node)
  node.forEachChild(child => visit(child, inspect))
}

// Interpret only the closed string/boolean expressions in route factories.
// No execution of plugins, evaluation of source text or URL sampling.
function value(node, env = new Map()) {
  if (ts.isStringLiteral(node)) return node.text
  if (ts.isIdentifier(node) && env.has(node.text)) return env.get(node.text)
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false
  if (ts.isConditionalExpression(node)) {
    const test = value(node.condition, env)
    assert.equal(typeof test, 'boolean')
    return value(test ? node.whenTrue : node.whenFalse, env)
  }
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map(span => value(span.expression, env) + span.literal.text).join('')
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return value(node.left, env) + value(node.right, env)
  }
  assert.fail('Unsupported route expression ' + node.getText())
}

function iterable(tree, loop) {
  const source = loop.expression
  if (ts.isIdentifier(source)) {
    assert.equal(name(source), 'MEASUREMENT_DRAFT_ACTIONS')
    imported(tree, './measurement-draft-actions.js', source.text)
    return MEASUREMENT_DRAFT_ACTIONS
  }
  if (ts.isAsExpression(source) && ts.isArrayLiteralExpression(source.expression)) {
    return source.expression.elements.map(row => {
      assert.ok(ts.isArrayLiteralExpression(row))
      return row.elements.map(cell => value(cell))
    })
  }
  // Both the canonical and deprecated Agent Readiness paths come from a
  // map over the production segments. Lower its actual template and suffix.
  assert.ok(ts.isCallExpression(source) && !source.questionDotToken && source.arguments.length <= 1)
  const id = name(source.expression)
  assert.equal(declarations(tree).get(id), 1)
  const stmt = loop.parent.statements.find(s => ts.isVariableStatement(s)
    && s.declarationList.declarations[0].name.text === id)
  const [, factory] = declaration(stmt)
  assert.ok(ts.isArrowFunction(factory) && factory.parameters.length === 1)
  const [suffix] = factory.parameters
  assert.ok(!suffix.dotDotDotToken)
  assert.notEqual(name(suffix.name), 'AGENT_READINESS_PATH_SEGMENTS')
  const [mapper] = method(factory.body, 'AGENT_READINESS_PATH_SEGMENTS', 'map', 1)
  imported(tree, '@canonry/canonry-contracts', 'AGENT_READINESS_PATH_SEGMENTS')
  assert.ok(ts.isArrowFunction(mapper) && mapper.parameters.length === 1)
  assert.ok(!mapper.parameters[0].dotDotDotToken)
  const segment = name(mapper.parameters[0].name)
  assert.notEqual(segment, name(suffix.name))
  return AGENT_READINESS_PATH_SEGMENTS.map(part => value(mapper.body, new Map([
    [name(suffix.name), value(source.arguments[0] ?? suffix.initializer)], [segment, part],
  ])))
}

function routes(tree, registration) {
  const [path] = registration.arguments
  if (ts.isStringLiteral(path)) return [{ path: path.text }]
  const block = registration.parent.parent
  const loop = ts.isBlock(block) ? block.parent : block
  if (ts.isForOfStatement(loop)) {
    assert.ok(ts.isVariableDeclarationList(loop.initializer) && loop.initializer.flags & ts.NodeFlags.Const)
    if (block !== loop) assert.equal(block.statements.length, 1)
    const binding = loop.initializer.declarations[0].name
    return iterable(tree, loop).map(item => {
      const env = new Map()
      if (ts.isArrayBindingPattern(binding)) {
        assert.ok(Array.isArray(item) && item.length === binding.elements.length)
        binding.elements.forEach((entry, i) => {
          assert.ok(!entry.dotDotDotToken && !entry.initializer)
          env.set(name(entry.name), item[i])
        })
      } else env.set(name(binding), item)
      return { path: value(path, env) }
    })
  }

  // A local factory registers one route per literal call in its parent.
  const factory = block.parent
  const arrow = ts.isArrowFunction(factory)
  assert.ok(arrow || ts.isFunctionDeclaration(factory))
  const stmt = arrow ? factory.parent.parent.parent : factory
  const id = arrow ? declaration(stmt)[0] : name(factory.name)
  assert.equal(declarations(tree).get(id), 1)
  assert.ok(factory.parameters.every(p => !p.dotDotDotToken && !p.initializer))
  assert.equal(block.statements.at(-1), registration.parent)
  const calls = stmt.parent.statements.filter(s => ts.isExpressionStatement(s)
    && ts.isCallExpression(s.expression) && s.expression.expression.text === id)
  assert.ok(calls.length)
  return calls.map(s => {
    const args = call(s.expression, id, factory.parameters.length)
    const env = new Map([[name(factory.parameters[0].name), value(args[0])]])
    for (const local of block.statements.slice(0, -1)) {
      const [key, expr] = declaration(local)
      env.set(key, value(expr, env))
    }
    return { path: value(path, env), factory, args }
  })
}

function outer(node) {
  while (ts.isParenthesizedExpression(node.parent) || ts.isAsExpression(node.parent)
    || ts.isNonNullExpression(node.parent)) node = node.parent
  return node
}

function readers(tree, handler, route) {
  const keys = new Set()
  const callbacks = new Set()
  function inspect(fn, paramIndex = 0, paramsOnly = false) {
    assert.ok(ts.isArrowFunction(fn) || ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn))
    assert.ok(!callbacks.has(fn))
    const param = fn.parameters[paramIndex]
    if (!param) return
    if (!paramsOnly) callbacks.add(fn)
    const id = name(param.name)
    assert.ok(!param.initializer && !param.dotDotDotToken)
    assert.equal(declarations(fn).get(id), 1, 'Shadowed request')
    const matches = n => ts.isIdentifier(n) && n.text === id
    function read(node) {
      if (paramsOnly) callbacks.add(fn)
      const target = outer(node)
      const use = target.parent
      if (ts.isPropertyAccessExpression(use) && use.expression === target) {
        const member = outer(use)
        const parent = member.parent
        assert.ok(!ts.isDeleteExpression(parent) && !ts.isPostfixUnaryExpression(parent))
        if (ts.isPrefixUnaryExpression(parent)) {
          assert.ok(![ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(parent.operator))
        }
        if (ts.isBinaryExpression(parent) && parent.left === member) {
          const op = parent.operatorToken.kind
          assert.ok(op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment)
        }
        keys.add(name(use.name))
      } else if (ts.isVariableDeclaration(use) && ts.isObjectBindingPattern(use.name)) {
        for (const entry of use.name.elements) {
          assert.ok(!entry.dotDotDotToken)
          keys.add(name(entry.propertyName ?? entry.name))
        }
      } else if (ts.isPropertyAssignment(use) && use.name.text === 'params') {
        // analytics/report forwards a reconstructed request to selection.
        const obj = use.parent
        assert.ok(obj.properties.every(p => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)))
        assert.equal(obj.properties.filter(p => p.name.text === 'params').length, 1)
        assert.ok(ts.isCallExpression(obj.parent) && obj.parent.arguments[0] === obj)
        forward(obj.parent)
      } else if (route.factory && ts.isCallExpression(use)) {
        // Webflow passes path keys into a distinct per-route reader.
        const index = route.factory.parameters.findIndex(p => name(p.name) === name(use.expression))
        const position = use.arguments.indexOf(target)
        assert.ok(index >= 0 && position >= 0 && !use.questionDotToken && !use.arguments.some(ts.isSpreadElement))
        assert.equal(declarations(route.factory).get(name(use.expression)), 1)
        inspect(route.args[index], position, true)
      } else assert.fail('Unmodeled params use ' + use.getText().slice(0, 100))
    }
    function forward(invocation) {
      const helper = name(invocation.expression)
      assert.ok(['selection', 'beginMutation'].includes(helper))
      assert.equal(declarations(tree).get(helper), 1)
      let scope = fn.parent
      let callee
      while (scope && !callee) {
        if (ts.isBlock(scope)) callee = scope.statements.find(s => ts.isFunctionDeclaration(s) && s.name.text === helper)
        scope = scope.parent
      }
      assert.ok(callee && !invocation.questionDotToken, helper)
      inspect(callee)
    }
    visit(fn.body, n => {
      if (paramsOnly) {
        if (matches(n)) read(n)
        return
      }
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'params') {
        assert.ok(matches(n.expression), 'Indirect request.params')
        // The Webflow factory validates either optional ID before dispatch.
        // Require both probes together, then check each concrete ID in read().
        const parent = n.parent.parent
        if (route.factory && tree.fileName.endsWith('/webflow-read-routes.ts')
          && ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
          for (const [expr, key] of [[parent.left, 'pageId'], [parent.right, 'itemId']]) {
            assert.ok(ts.isPropertyAccessExpression(expr) && name(expr.name) === key
              && ts.isPropertyAccessExpression(expr.expression) && name(expr.expression.name) === 'params'
              && matches(expr.expression.expression))
          }
        } else read(n)
      }
      if (matches(n)) {
        const use = outer(n).parent
        if (ts.isElementAccessExpression(use) && use.expression === outer(n)) assert.fail('Computed request property')
        if (ts.isVariableDeclaration(use) && use.initializer === outer(n)) assert.fail('Request alias')
        if (ts.isBinaryExpression(use) && use.operatorToken.kind === ts.SyntaxKind.EqualsToken) assert.fail('Request assignment')
      }
      if (ts.isCallExpression(n) && ['selection', 'beginMutation'].includes(n.expression.text)
        && n.arguments[0] && matches(n.arguments[0])) forward(n)
    })
  }
  inspect(handler)
  return { keys, callbacks }
}

// The two connection telemetry callbacks both receive Fastify's request
// at position zero. Verify that link before following their parameter reads.
function connectionWrapper(tree) {
  const wrapper = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name.text === 'connectionRoute')
  assert.ok(wrapper && wrapper.body.statements.length === 1)
  const [result] = wrapper.body.statements
  assert.ok(ts.isReturnStatement(result) && ts.isArrowFunction(result.expression))
  const forwarded = result.expression
  const request = name(forwarded.parameters[0].name)
  assert.equal(declarations(forwarded).get(request), 1)
  const callbacks = new Set(wrapper.parameters.slice(1).map(p => name(p.name)))
  const called = new Set()
  assert.equal(callbacks.size, 2)
  for (const key of callbacks) assert.equal(declarations(wrapper).get(key), 1)
  visit(forwarded.body, node => {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return
    if (callbacks.has(node.expression.text)) {
      assert.ok(!node.questionDotToken && name(node.arguments[0]) === request)
      assert.ok(!called.has(node.expression.text))
      called.add(node.expression.text)
    }
  })
  assert.deepEqual(called, callbacks)
}

export function routeParamSites() {
  const remaining = new Map()
  for (const [path, verbs] of Object.entries(document.paths)) {
    for (const [verb, operation] of Object.entries(verbs)) {
      const params = (operation.parameters ?? []).filter(p => p.in === 'path')
      remaining.set(verb + ' ' + path, new Set(params.map(p => p.name)))
    }
  }
  const sites = []
  // OAuth protocol endpoints and local session, demo and asset handlers
  // are outside the public OpenAPI plugin. Include the local Aero plugin.
  const files = globSync('packages/api-routes/src/**/*.ts').filter(file => !file.endsWith('/oauth.ts'))
  assert.ok(files.includes('packages/api-routes/src/connection-telemetry.ts'))
  files.push('packages/canonry/src/agent/agent-routes.ts')
  for (const { rule: { file }, tree } of proofSources(files.sort().map(file => ({ file })))) {
    if (file === 'packages/api-routes/src/connection-telemetry.ts') connectionWrapper(tree)
    const checked = new Set()
    visit(tree, n => {
      if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)
        || n.expression.expression.text !== 'app' || !['get', 'post', 'put', 'patch', 'delete'].includes(n.expression.name.text)) return
      assert.ok(!n.questionDotToken && !n.expression.questionDotToken && [2, 3].includes(n.arguments.length)
        && !n.arguments.some(ts.isSpreadElement))
      let handler = n.arguments.at(-1)
      let subject
      if (ts.isCallExpression(handler)) {
        imported(tree, './connection-telemetry.js', 'connectionRoute')
        const [app, identify, handle] = call(handler, 'connectionRoute', 3)
        assert.equal(name(app), 'app')
        subject = identify
        handler = handle
      }
      for (const route of routes(tree, n)) {
        assert.match(route.path, /^\/(?:[\w.-]+|:\w+)(?:\/(?:[\w.-]+|:\w+))*$/)
        const key = name(n.expression.name) + ' /api/v1' + route.path.replace(/:(\w+)/g, '{$1}')
        const expected = remaining.get(key)
        assert.ok(remaining.delete(key), 'Unknown or duplicate route ' + key)
        // The legacy redirect identifies its project through signed OAuth
        // state. Its historical URL name must not be required by the handler.
        if (key === 'get /api/v1/projects/{name}/google/callback') expected.delete('name')
        const { keys, callbacks } = readers(tree, handler, route)
        assert.deepEqual(keys, expected, file + ' ' + key)
        if (keys.size) for (const fn of callbacks) checked.add(fn)
        if (subject) {
          const reads = readers(tree, subject, route)
          for (const field of reads.keys) assert.ok(expected.has(field), key)
          if (reads.keys.size) checked.add(subject)
        }
      }
    })
    for (const fn of checked) sites.push({ file, start: fn.getStart(tree) })
  }
  assert.deepEqual([...remaining.keys()], [], 'Unmodeled OpenAPI operations')
  return sites
}
