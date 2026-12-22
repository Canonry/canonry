// A fill's snapshot timestamp can be arbitrarily later than the next sweep.
// Compare any two answers admitted to a timeline series. Assume standard
// SQLite ORDER BY/LIMIT, Array, Map and localeCompare on canonical UTC stamps.
// Query attribution and choice of the answer representing a slot are separate.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as ts from 'typescript/ast'
import { querySnapshots, runs } from '../../packages/db/src/schema.ts'
import { query } from './query.mjs'
import { proofSources } from './sources.mjs'

const { asc, desc } = createRequire(new URL('../../packages/api-routes/package.json', import.meta.url))('drizzle-orm')
const file = 'packages/api-routes/src/history.ts'
const sign = x => `(ite (< ${x} 0) (- 1) (ite (> ${x} 0) 1 0))`
const first = (x, y) => `(ite (= ${x} 0) ${y} ${x})`

function only(list, label) {
  assert.equal(list.length, 1, label)
  return list[0]
}

function id(node) {
  assert.ok(ts.isIdentifier(node))
  return node.text
}

function local(body, name) {
  const vars = body.statements.filter(s => ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Const))
    .flatMap(s => [...s.declarationList.declarations]).filter(d => d.name.text === name)
  return only(vars, name).initializer
}

function member(node, key) {
  assert.ok(ts.isPropertyAccessExpression(node) && !ts.isOptionalChain(node))
  assert.equal(id(node.name), key)
  return node.expression
}

function call(node, arity) {
  assert.ok(ts.isCallExpression(node) && !ts.isOptionalChain(node))
  assert.equal(node.arguments.length, arity)
  return [...node.arguments]
}

function method(node, key, arity) {
  const args = call(node, arity)
  return [member(node.expression, key), ...args]
}

function params(fn, count) {
  assert.ok(!fn.asteriskToken && !fn.modifiers?.length && fn.parameters.length === count)
  return fn.parameters.map(p => {
    assert.ok(!p.questionToken && !p.initializer && !p.dotDotDotToken)
    return id(p.name)
  })
}

// Read the actual direction and column through the route's Drizzle dialect.
function orderKey(node) {
  const [field] = call(node, 1)
  const op = id(node.expression)
  assert.ok(op === 'asc' || op === 'desc')
  assert.ok(ts.isPropertyAccessExpression(field) && !ts.isOptionalChain(field) && id(field.expression) === 'runs')
  const column = runs[id(field.name)]
  assert.ok(column.notNull && column.columnType === 'SQLiteText')
  const { sql, params } = query((op === 'asc' ? asc : desc)(column))
  assert.equal(params.length, 0)
  const match = /^"runs"\."(created_at|id)" (asc|desc)$/.exec(sql)
  assert.ok(match, sql)
  const key = match[1] === 'id' ? 'runId' : 'created'
  return match[2] === 'asc' ? key : `(- ${key})`
}

function selection(node, limited) {
  const reverse = node.expression.name?.text === 'reverse'
  const [fetch] = method(reverse ? method(node, 'reverse', 0)[0] : node, 'all', 0)
  const [ordered, limit] = limited ? method(fetch, 'limit', 1) : [fetch]
  if (limited) assert.equal(id(limit), 'requestedLimit')
  const [filtered, primary, secondary] = method(ordered, 'orderBy', 2)
  const [source, filter] = method(filtered, 'where', 1)
  const [select, table] = method(source, 'from', 1)
  assert.equal(id(filter), 'runKindFilter')
  assert.equal(id(table), 'runs')
  assert.equal(id(member(method(select, 'select', 0)[0], 'db')), 'app')
  const sql = first(orderKey(primary), orderKey(secondary))
  return { sql, order: reverse ? `(- ${sql})` : sql }
}

function projection(node, source, reads, tuple) {
  if (tuple) {
    assert.ok(ts.isNewExpression(node) && id(node.expression) === 'Map')
    node = only(node.arguments, source)
  }
  const [array, fn] = method(node, 'map', 1)
  assert.equal(id(array), source)
  reads.add(array)
  assert.ok(ts.isArrowFunction(fn))
  const [row, index] = params(fn, tuple === 'position' ? 2 : 1)
  if (!tuple) return assert.equal(id(member(fn.body, 'id')), row)
  assert.ok(ts.isArrayLiteralExpression(fn.body) && fn.body.elements.length === 2)
  const [key, value] = fn.body.elements
  if (index) assert.deepEqual([id(key), id(value)], [row, index])
  else assert.deepEqual([id(member(key, 'id')), id(member(value, tuple))], [row, row])
}

function snapshots(body, reads) {
  const [where] = method(local(body, 'rawSnapshots'), 'all', 0)
  const [from, filter] = method(where, 'where', 1)
  const [select, table] = method(from, 'from', 1)
  assert.equal(id(table), 'querySnapshots')
  const [db, columns] = method(select, 'select', 1)
  assert.equal(id(member(db, 'db')), 'app')
  const [predicate] = call(filter, 2)
  assert.equal(id(filter.expression), 'and')
  const [field, ids] = call(predicate, 2)
  assert.equal(id(predicate.expression), 'inArray')
  assert.equal(id(member(field, 'runId')), 'querySnapshots')
  assert.equal(id(ids), 'runIds')
  reads.add(ids)
  const [source, fn] = method(local(body, 'allSnapshots'), 'map', 1)
  assert.ok(id(source) === 'rawSnapshots' && ts.isArrowFunction(fn) && ts.isParenthesizedExpression(fn.body))
  const [row] = params(fn, 1)
  for (const [object, owner] of [[columns, 'querySnapshots'], [fn.body.expression, row]]) {
    assert.ok(ts.isObjectLiteralExpression(object) && object.properties.every(p => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)))
    for (const key of ['runId', 'createdAt', 'location']) {
      assert.equal(id(member(only(object.properties.filter(p => p.name.text === key), key).initializer, key)), owner)
    }
  }
}

// The two positions differ by an arbitrary positive array-index distance.
// Subtracting array indices is exact in binary64. Only signs are observable.
function comparator(fn, reads) {
  const names = params(fn, 2)
  assert.equal(new Set(names).size, 2)
  const ret = only(fn.body.statements)
  assert.ok(ts.isReturnStatement(ret))
  function position(node) {
    assert.ok(ts.isNonNullExpression(node))
    const [map, key] = method(node.expression, 'get', 1)
    assert.equal(id(map), 'runPosition')
    reads.add(map)
    return id(member(key, 'runId'))
  }
  function direction(a, b, order) {
    assert.ok(names.includes(a) && names.includes(b))
    return a === b ? '0' : a === names[0] ? order : `(- ${order})`
  }
  function lower(node) {
    if (ts.isParenthesizedExpression(node)) return lower(node.expression)
    if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken) return first(lower(node.left), lower(node.right))
      assert.equal(node.operatorToken.kind, ts.SyntaxKind.MinusToken)
      return direction(position(node.left), position(node.right), 'positions')
    }
    const [a, b] = method(node, 'localeCompare', 1)
    return direction(id(member(a, 'createdAt')), id(member(b, 'createdAt')), 'snapshot')
  }
  return lower(ret.expression)
}

function extract(tree) {
  const root = only(tree.statements.filter(n => ts.isFunctionDeclaration(n) && n.name?.text === 'historyRoutes'))
  const route = only(root.body.statements.filter(s => ts.isExpressionStatement(s) && ts.isCallExpression(s.expression)
    && s.expression.arguments[0]?.text === '/projects/:name/timeline'))
  const [app, , fn] = method(route.expression, 'get', 2)
  assert.ok(id(app) === 'app' && ts.isArrowFunction(fn) && ts.isBlock(fn.body))
  const body = fn.body
  const helper = name => only(body.statements.filter(n => ts.isFunctionDeclaration(n) && n.name?.text === name), name)
  const reads = new Set()
  // The order is proved over one project's visibility sweeps; bind that scope as written.
  assert.equal(local(body, 'runKindFilter').getText(tree).replace(/\s+/g, ' '),
    "and( eq(runs.projectId, project.id), notProbeRun(), eq(runs.kind, RunKinds['answer-visibility']), )",
    'The timeline must read only this project\u2019s non-probe visibility runs')
  const window = local(body, 'projectRuns')
  assert.ok(ts.isConditionalExpression(window) && ts.isBinaryExpression(window.condition))
  assert.ok(id(window.condition.left) === 'requestedLimit' && window.condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken
    && window.condition.right.kind === ts.SyntaxKind.NullKeyword)
  projection(local(body, 'runIds'), 'projectRuns', reads)
  projection(local(body, 'runCreatedAtById'), 'projectRuns', reads, 'createdAt')
  projection(local(body, 'runLocationById'), 'projectRuns', reads, 'location')
  projection(local(body, 'runPosition'), 'runIds', reads, 'position')
  snapshots(body, reads)
  const [queries, build] = method(local(body, 'timeline'), 'map', 1)
  assert.ok(id(queries) === 'projectQueries' && ts.isArrowFunction(build))
  const answer = helper('oneAnswerPerRunAndLocation')
  params(answer, 1)
  const returns = []
  function collect(node) {
    if (ts.isFunctionLikeDeclaration(node)) return
    if (ts.isReturnStatement(node)) returns.push(node)
    node.forEachChild(collect)
  }
  collect(answer.body)
  const output = only(returns)
  assert.equal(output.parent, answer.body)
  for (const input of [output.expression, local(build.body, 'qSnapshots')]) {
    const [, compare] = method(input, 'sort', 1)
    assert.equal(id(compare), 'bySweep')
    reads.add(compare)
  }
  const actual = comparator(helper('bySweep'), reads)

  // location-history.mjs checks all three computeTransitions call sites.
  // Reject aliases, mutations, shadowed builtins or bypassing either sort.
  const imports = { asc: 'drizzle-orm', desc: 'drizzle-orm', and: 'drizzle-orm', inArray: 'drizzle-orm',
    runs: '@canonry/canonry-db', querySnapshots: '@canonry/canonry-db' }
  const lookups = ['runCreatedAtById', 'runLocationById']
  const bindings = ['projectRuns', 'runIds', 'runPosition', ...lookups].map(key => local(body, key).parent.name)
  bindings.push(helper('bySweep').name, answer.name, helper('computeTransitions').name, local(build.body, 'qSnapshots').parent.name)
  const watched = new Set(bindings.map(id))
  for (const binding of bindings) reads.add(binding)
  const series = []
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.text === 'computeTransitions') {
      const [rows, scope] = call(node, 2)
      reads.add(node.expression)
      if (ts.isIdentifier(rows)) {
        assert.equal(id(rows), 'qSnapshots')
        reads.add(rows)
      } else {
        call(rows, 1)
        assert.equal(id(rows.expression), 'oneAnswerPerRunAndLocation')
        reads.add(rows.expression)
      }
      assert.ok(ts.isStringLiteral(scope) && scope.text === (ts.isIdentifier(rows) ? 'query' : 'location'))
      series.push(scope.text)
    }
    if (ts.isIdentifier(node) && watched.has(node.text) && !reads.has(node)) {
      const access = node.parent
      if (node.text === 'projectRuns') {
        assert.ok(member(access, 'length') === node && ts.isBinaryExpression(access.parent)
          && access.parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
      } else {
        assert.ok(lookups.includes(node.text) && member(access, 'get') === node && ts.isCallExpression(access.parent),
          'Unsupported timeline reference ' + node.text)
      }
    }
    if (node.name && ts.isIdentifier(node.name) && (ts.isParameterDeclaration(node) || ts.isBindingElement(node)
      || ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node))) {
      assert.ok(!Object.hasOwn(imports, node.name.text) && node.name.text !== 'Map', node.name.text)
    }
    node.forEachChild(visit)
  }
  visit(fn)
  assert.deepEqual(series.sort(), ['location', 'location', 'query'])
  for (const [key, source] of Object.entries(imports)) {
    const statement = only(tree.statements.filter(s => ts.isImportDeclaration(s) && s.importClause?.namedBindings?.elements
      ?.some(i => i.name.text === key && !i.propertyName && !i.isTypeOnly)), key)
    assert.ok(!statement.importClause.isTypeOnly && statement.moduleSpecifier.text === source)
  }
  return [selection(window.whenTrue, false), selection(window.whenFalse, true)].map((plan, i) => {
    // Free signs give arbitrary SQLite text orders and independent snapshot
    // times. The same primary key denotes one run with one creation time.
    const domain = '(and (=> (= runId 0) (= created 0)) (<= 1 distance 4294967294))'
    const older = '(or (< created 0) (and (= created 0) (< runId 0)))'
    const wanted = `(ite (= runId 0) ${sign('snapshot')} (ite ${older} (- 1) 1))`
    const result = `(let ((positions (* distance ${sign(plan.order)}))) (= ${sign(actual)} ${wanted}))`
    // A limited read must also select newest first before reversing the page.
    const newest = `(= ${sign(plan.sql)} (ite (= runId 0) 0 (ite ${older} 1 (- 1))))`
    return {
      name: 'timeline sweep order ' + (i ? 'limited' : 'all'),
      variables: { runId: 'Int', created: 'Int', snapshot: 'Int', distance: 'Int' },
      actual: `(=> ${domain} ${i ? `(and ${newest} ${result})` : result})`, expected: 'true',
    }
  })
}

export function sweepOrderClaims() {
  assert.ok(runs.id.primary && runs.id.notNull && runs.createdAt.notNull && querySnapshots.runId.notNull && querySnapshots.createdAt.notNull)
  for (const { tree } of proofSources([{ file }])) return extract(tree)
  throw new Error('Missing timeline order')
}
