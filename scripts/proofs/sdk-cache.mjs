// Track opaque request records through each generated TanStack helper.
// Spreads preserve every unknown field, with the rightmost source winning.
// Assume plain stable records, a nonempty base URL when overridden, and
// TanStack's identity options helpers. Stop at the tuple before hashing.
// Authentication context, cache lifetime and transport are external.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { buildOpenApiDocument } from '../../packages/api-routes/src/openapi.ts'
import * as helpers from '../../packages/api-client-generated/src/generated/@tanstack/react-query.gen.ts'
import * as exported from '../../packages/api-client-generated/src/react-query.ts'
import { verifyClient } from './client.mjs'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, name } from './syntax.mjs'

const file = 'packages/api-client-generated/src/generated/@tanstack/react-query.gen.ts'
const dimensions = ['body', 'headers', 'path', 'query']

function unwrap(node) {
  while (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression
  return node
}

// Only fixed field reads and the single key tuple slot can carry a record.
function source(expr) {
  const node = unwrap(expr)
  if (ts.isPropertyAccessExpression(node)) {
    return source(node.expression) + (node.questionDotToken ? '?.' : '.') + name(node.name)
  }
  if (ts.isElementAccessExpression(node)) {
    assert.ok(!node.questionDotToken && ts.isNumericLiteral(node.argumentExpression) && node.argumentExpression.text === '0')
    return source(node.expression) + '[0]'
  }
  return name(node)
}

function record(node, keys, spreads = []) {
  const object = unwrap(node)
  assert.ok(ts.isObjectLiteralExpression(object))
  const fields = new Map()
  const inputs = []
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) {
      assert.equal(fields.size, 0, 'Spread can replace a fixed field')
      inputs.push(source(property.expression))
    } else {
      assert.ok(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
      const key = name(property.name)
      assert.ok(!fields.has(key) && !property.objectAssignmentInitializer, key)
      fields.set(key, property.initializer ?? property.name)
    }
  }
  assert.deepEqual(inputs, spreads)
  assert.deepEqual(new Set(fields.keys()), new Set(keys))
  return Object.fromEntries(fields)
}

function distinct(ids) {
  assert.equal(new Set(ids).size, ids.length, 'Shadowed request binding')
}

function parameters(fn, arity, isAsync = false) {
  assert.ok(ts.isArrowFunction(fn) && fn.parameters.length === arity)
  assert.deepEqual((fn.modifiers ?? []).map(m => m.kind), isAsync ? [ts.SyntaxKind.AsyncKeyword] : [])
  return fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken)
    return p.name
  })
}

function bindings(pattern, keys) {
  assert.ok(ts.isObjectBindingPattern(pattern))
  const fields = new Map()
  for (const element of pattern.elements) {
    assert.ok(!element.initializer && !element.dotDotDotToken)
    fields.set(name(element.propertyName ?? element.name), name(element.name))
  }
  assert.equal(pattern.elements.length, keys.length)
  assert.deepEqual(new Set(fields.keys()), new Set(keys))
  return Object.fromEntries(fields)
}

function baseUrl(expr, options) {
  assert.ok(ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  assert.equal(source(expr.left), options + '?.baseUrl')
  const fallback = expr.right
  assert.ok(ts.isPropertyAccessExpression(fallback) && !fallback.questionDotToken && name(fallback.name) === 'baseUrl')
  const read = fallback.expression
  assert.ok(ts.isCallExpression(read) && !read.questionDotToken && !read.arguments.length)
  assert.ok(ts.isPropertyAccessExpression(read.expression) && !read.expression.questionDotToken && name(read.expression.name) === 'getConfig')
  const selected = unwrap(read.expression.expression)
  assert.ok(ts.isBinaryExpression(selected) && selected.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  assert.equal(source(selected.left), options + '?.client')
  assert.equal(name(selected.right), 'client')
}

// The key builder starts from the operation and base URL. The page builder
// starts from the entire key, then merges individual fields into each record.
// Check guards by destination so no write can change a sibling dimension.
function builder(fn, paged) {
  const args = parameters(fn, paged ? 2 : 4).map(name)
  const [identity, opts, infinite, tags] = args
  const [init, ...rest] = fn.body.statements
  const [target, initial] = declaration(init)
  distinct([...args, target])
  const result = rest.pop()
  assert.ok(ts.isReturnStatement(result))
  const pending = new Set(dimensions)
  if (paged) {
    record(initial, [], [identity + '[0]'])
    assert.equal(source(result.expression), target)
  } else {
    pending.add('_infinite').add('tags')
    const fields = record(initial, ['_id', 'baseUrl'])
    assert.equal(name(fields._id), identity)
    baseUrl(fields.baseUrl, opts)
    assert.ok(ts.isArrayLiteralExpression(result.expression) && result.expression.elements.length === 1)
    assert.equal(name(result.expression.elements[0]), target)
  }
  for (const stmt of rest) {
    assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isBlock(stmt.thenStatement))
    const body = stmt.thenStatement.statements
    assert.ok(body.length === 1 && ts.isExpressionStatement(body[0]))
    const write = body[0].expression
    assert.ok(ts.isBinaryExpression(write) && write.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    const key = name(write.left.name)
    assert.ok(pending.delete(key), key)
    assert.equal(source(write.left), target + '.' + key)
    const flag = key === '_infinite' ? infinite : key === 'tags' ? tags : undefined
    assert.equal(source(stmt.expression), flag ?? opts + (paged ? '.' : '?.') + key)
    if (paged) record(write.right, [], [identity + '[0].' + key, opts + '.' + key])
    else assert.equal(source(write.right), flag ?? opts + '.' + key)
  }
  assert.equal(pending.size, 0, 'Missing request dimensions ' + [...pending])
}

function pageSource(stmts, { pageParam, queryKey }, field) {
  const [page, choice] = declaration(stmts[0])
  assert.ok(ts.isConditionalExpression(choice))
  const test = choice.condition
  assert.ok(ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
  assert.ok(ts.isTypeOfExpression(test.left) && name(test.left.expression) === pageParam)
  assert.ok(ts.isStringLiteral(test.right) && test.right.text === 'object')
  assert.equal(name(choice.whenTrue), pageParam)
  const { query } = record(choice.whenFalse, ['query'])
  assert.equal(name(record(query, [field])[field]), pageParam)
  const [params, merge] = declaration(stmts[1])
  assert.deepEqual(call(merge, 'createInfiniteParams', 2).map(name), [queryKey, page])
  return [page, params]
}

// The query must use its own key as the final source of identity. For
// mutations the invocation takes priority over the factory defaults.
function callback(fn, id, outer, read, field) {
  const [arg] = parameters(fn, 1, true)
  const ctx = read ? bindings(arg, field ? ['queryKey', 'signal', 'pageParam'] : ['queryKey', 'signal']) : {}
  const stmts = fn.body.statements
  assert.equal(stmts.length, field ? 4 : 2)
  const locals = field ? pageSource(stmts, ctx, field) : []
  const override = read ? locals.at(-1) ?? ctx.queryKey + '[0]' : name(arg)
  const load = stmts.at(-2)
  assert.ok(ts.isVariableStatement(load) && (load.declarationList.flags & ts.NodeFlags.Const))
  assert.equal(load.declarationList.declarations.length, 1)
  const [binding] = load.declarationList.declarations
  const { data } = bindings(binding.name, ['data'])
  distinct([...outer, ...Object.values(ctx), ...locals, data, ...(read ? [] : [override])])
  assert.ok(ts.isAwaitExpression(binding.initializer))
  const [request] = call(binding.initializer.expression, id, 1)
  const fields = record(request, read ? ['signal', 'throwOnError'] : ['throwOnError'], [outer[0], override])
  assert.equal(fields.throwOnError.kind, ts.SyntaxKind.TrueKeyword)
  if (read) assert.equal(name(fields.signal), ctx.signal)
  assert.ok(ts.isReturnStatement(stmts.at(-1)) && name(stmts.at(-1).expression) === data)
}

function factory(take, id, read, field) {
  const prefix = id + (field ? 'Infinite' : '')
  const key = prefix + 'QueryKey'
  if (read) {
    const fn = take(key)
    const [options] = parameters(fn, 1)
    const [operation, input, mode] = call(fn.body, 'createQueryKey', field ? 3 : 2)
    assert.ok(ts.isStringLiteral(operation) && operation.text === id)
    assert.equal(name(input), name(options))
    if (field) assert.equal(mode.kind, ts.SyntaxKind.TrueKeyword)
  }

  const fn = take(prefix + (read ? 'Options' : 'Mutation'))
  const outer = parameters(fn, 1).map(name)
  let value = fn.body
  if (ts.isBlock(value)) {
    const [init, result] = value.statements
    assert.equal(value.statements.length, 2)
    const [local, expression] = declaration(init)
    outer.push(local)
    assert.ok(ts.isReturnStatement(result) && source(result.expression) === local)
    value = expression
  }
  let handler
  if (read) {
    const [object] = call(value, field ? 'infiniteQueryOptions' : 'queryOptions', 1)
    const { queryFn, queryKey } = record(object, ['queryKey', 'queryFn'])
    assert.equal(name(call(queryKey, key, 1)[0]), outer[0])
    handler = queryFn
  } else {
    handler = record(value, ['mutationFn']).mutationFn
  }
  callback(handler, id, outer, read, field)
  return handler
}

// Only these Bing endpoints take a page index. A URL filter called "page"
// must survive pagination, including on reads with an offset parameter.
const pageIndexes = new Set(['url-traffic', 'url-children', 'links'].map(route => '/api/v1/projects/{name}/bing/' + route))

function pagination(path, route) {
  const query = new Set((route.parameters ?? []).filter(p => p.in === 'query').map(p => p.name))
  if (pageIndexes.has(path)) {
    assert.ok(query.has('page'), path)
    return 'page'
  }
  assert.ok(!query.has('offset') || !query.has('cursor'), path)
  return ['cursor', 'offset'].find(key => query.has(key))
}

export function cacheBindings(operations = verifyClient().operations) {
  const sites = []
  const { paths } = buildOpenApiDocument({ includeCanonryLocal: true })
  for (const { tree } of proofSources([{ file }])) {
    const symbols = declarations(tree)
    const imports = new Map()
    const functions = new Map()
    for (const stmt of tree.statements) {
      if (ts.isTypeAliasDeclaration(stmt)) continue
      if (ts.isImportDeclaration(stmt)) {
        if (stmt.importClause.isTypeOnly) continue
        for (const item of stmt.importClause.namedBindings.elements) {
          if (item.isTypeOnly) continue
          const id = name(item.name)
          assert.ok(!item.propertyName && symbols.get(id) === 1, id)
          imports.set(id, stmt.moduleSpecifier.text)
        }
      } else {
        const [id, fn] = declaration(stmt)
        assert.equal(symbols.get(id), 1, id)
        if (id !== 'createQueryKey' && id !== 'createInfiniteParams') {
          assert.ok(stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword), id)
          assert.ok(typeof helpers[id] === 'function' && helpers[id] === exported[id], id)
        }
        functions.set(id, fn)
      }
    }
    assert.equal(imports.get('client'), '../client.gen.js')
    for (const id of ['queryOptions', 'infiniteQueryOptions']) assert.equal(imports.get(id), '@tanstack/react-query')
    const bind = fn => sites.push({ file, start: fn.getStart(tree) })
    function take(id) {
      const fn = functions.get(id)
      assert.ok(functions.delete(id), 'Missing helper ' + id)
      bind(fn)
      return fn
    }
    builder(take('createQueryKey'), false)
    builder(take('createInfiniteParams'), true)
    for (const [id, operation] of operations) {
      const [verb, path] = operation.split(' ')
      const route = paths[path][verb.toLowerCase()]
      assert.equal(route.operationId, id)
      assert.equal(imports.get(id), '../sdk.gen.js', id)
      try {
        const read = verb === 'GET'
        // A scalar request body could be falsy and disappear from the key.
        if (read) assert.ok(!route.requestBody, 'Revisit body identity for GET')
        bind(factory(take, id, read))
        const field = read && pagination(path, route)
        if (field) bind(factory(take, id, read, field))
      } catch (error) {
        throw new Error(file + ' ' + operation, { cause: error })
      }
    }
    assert.deepEqual([...functions.keys()], [], 'Unexpected generated cache helpers')
  }
  return sites
}
