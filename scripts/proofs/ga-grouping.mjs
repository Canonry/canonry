// Lower the dimensions and SQL builder in the live acquisition read. The
// induction starts with the rows satisfying its shared WHERE predicate and
// assumes the standard SQLite semantics of GROUP BY, COALESCE and SUM.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { gaAcquisitionDimensionSchema, gaAcquisitionRowSchema } from '../../packages/contracts/src/ga.ts'
import { gaAcquisitionDaily } from '../../packages/db/src/schema.ts'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, method, name } from './syntax.mjs'

const file = 'packages/api-routes/src/ga-acquisition.ts'
export const gaGroupingLemmas = ['GASelection', 'GAProjection', 'GAInsert', 'GAPartition']

function step(node, member, arity = 1) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken, member)
  const prop = node.expression
  assert.ok(ts.isPropertyAccessExpression(prop) && !prop.questionDotToken && name(prop.name) === member, member)
  assert.equal(node.arguments.length, arity)
  return [prop.expression, ...node.arguments]
}

function sql(node, text, fields) {
  assert.ok(ts.isTaggedTemplateExpression(node) && name(node.tag) === 'sql')
  const template = node.template
  const term = [template.head.text, ...template.templateSpans.map(s => s.literal.text)].join('?')
  assert.equal(term.trim().replaceAll(/\s*([(),?])\s*/g, '$1'), text)
  assert.deepEqual(template.templateSpans.map(s => s.expression.getText()), fields.map(k => 'acquisition.' + k))
}

// A key goes through the same expression in both the field map and the SQL
// group list. A non-null normalized page wins even when it is the empty string.
function columns(values, keys) {
  sql(values.landingPage, 'coalesce(?,?)', ['landingPageNormalized', 'landingPage'])
  const props = values.dimensions.properties
  const fields = {}
  for (const p of props) {
    const key = name(p.name)
    if (ts.isShorthandPropertyAssignment(p)) {
      assert.ok(!p.objectAssignmentInitializer && key === 'landingPage')
      fields[key] = '(if r.hasNormalized then r.normalized else r.landingPage)'
    } else {
      assert.ok(ts.isPropertyAssignment(p) && ts.isPropertyAccessExpression(p.initializer))
      assert.equal(name(p.initializer.expression), 'acquisition')
      const column = name(p.initializer.name)
      assert.ok(keys.includes(column))
      fields[key] = 'r.' + column
    }
    assert.ok(gaAcquisitionDaily[key].notNull && gaAcquisitionDaily[key].dataType === 'string')
  }
  assert.equal(props.length, keys.length)
  assert.deepEqual(Object.keys(fields).sort(), keys.toSorted())
  return keys.map(k => JSON.stringify(k) + ' := ' + fields[k]).join(', ')
}

function selection(node, callback) {
  assert.ok(ts.isConditionalExpression(node))
  const test = node.condition
  assert.ok(ts.isBinaryExpression(test) && test.operatorToken.getText() === '===')
  assert.equal(test.left.getText(), 'query.groupBy')
  assert.equal(name(test.right), 'undefined')
  function contents(branch) {
    assert.ok(ts.isArrayLiteralExpression(branch) && branch.elements.length === 1 && ts.isSpreadElement(branch.elements[0]))
    return branch.elements[0].expression
  }
  assert.equal(contents(node.whenTrue).getText(), 'gaAcquisitionDimensionSchema.options')
  const unique = contents(node.whenFalse)
  assert.ok(ts.isNewExpression(unique) && name(unique.expression) === 'Set' && unique.arguments.length === 1)
  const [split, parse] = step(unique.arguments[0], 'map')
  const [source, separator] = step(split, 'split')
  assert.equal(source.getText(), 'query.groupBy')
  assert.ok(ts.isStringLiteral(separator) && separator.text === ',')
  const [key, body] = callback(parse)
  const [trim] = method(body, 'gaAcquisitionDimensionSchema', 'parse', 1)
  method(trim, key, 'trim', 0)
}

function projection(node, callback, select) {
  const [mapping] = method(node, 'groupBy', 'map', 1)
  const [key, body] = callback(mapping)
  assert.notEqual(key, 'dimensions')
  if (select) {
    assert.ok(ts.isArrayLiteralExpression(body) && body.elements.length === 2)
    assert.equal(name(body.elements[0]), key)
  }
  const lookup = select ? body.elements[1] : body
  assert.ok(ts.isElementAccessExpression(lookup) && !lookup.questionDotToken)
  assert.equal(name(lookup.expression), 'dimensions')
  assert.equal(name(lookup.argumentExpression), key)
}

function total(node) {
  assert.ok(ts.isPropertyAccessExpression(node) && name(node.name) === 'total')
  assert.ok(ts.isNonNullExpression(node.expression))
  return step(node.expression.expression, 'get', 0)[0]
}

function records(node) {
  const [source, predicate] = step(node, 'where')
  assert.equal(name(predicate), 'where')
  const [select, table] = step(source, 'from')
  assert.equal(name(table), 'acquisition')
  const [db, args] = step(select, 'select')
  assert.equal(db.getText(), 'app.db')
  assert.ok(ts.isObjectLiteralExpression(args))
  return args.properties
}

function aggregation(v, callback) {
  const [sum, cast] = step(v.sessions, 'mapWith')
  assert.equal(name(cast), 'Number')
  sql(sum, 'coalesce(sum(?),0)', ['sessions'])
  assert.ok(gaAcquisitionDaily.sessions.notNull && gaAcquisitionDaily.sessions.getSQLType() === 'integer')

  const selected = ts.isAsExpression(v.selected) ? v.selected.expression : v.selected
  projection(method(selected, 'Object', 'fromEntries', 1)[0], callback, true)
  const [query, keys] = step(v.grouped, 'groupBy')
  assert.ok(ts.isSpreadElement(keys))
  projection(keys.expression, callback, false)
  const fields = records(query)
  assert.equal(fields.length, 2)
  assert.ok(ts.isSpreadAssignment(fields[0]) && name(fields[0].expression) === 'selected')
  assert.ok(ts.isShorthandPropertyAssignment(fields[1]) && !fields[1].objectAssignmentInitializer && name(fields[1].name) === 'sessions')

  const amount = records(total(v.totalSessions))
  assert.equal(amount.length, 1)
  assert.equal(name(amount[0].name), 'total')
  assert.equal(name(amount[0].initializer), 'sessions')
  const [select, subquery] = step(total(v.totalRows), 'from')
  assert.ok(ts.isStringLiteral(method(subquery, 'grouped', 'as', 1)[0]))
  const [db, count] = step(select, 'select')
  assert.equal(db.getText(), 'app.db')
  assert.ok(ts.isObjectLiteralExpression(count) && count.properties.length === 1)
  assert.equal(name(count.properties[0].name), 'total')
  call(count.properties[0].initializer, 'count', 0)

  // Pagination applies to the ordered groups, never to either total.
  const [paged] = step(v.rows, 'all', 0)
  const [limited, offset] = step(paged, 'offset')
  const [ordered, limit] = step(limited, 'limit')
  const [order] = method(ordered, 'grouped', 'orderBy', 1)
  assert.ok(ts.isSpreadElement(order))
  assert.deepEqual([name(offset), name(limit), name(order.expression)], ['offset', 'limit', 'order'])
}

// Order by every projected column to break ties across page boundaries.
function ordering(order, callback) {
  assert.ok(ts.isArrayLiteralExpression(order) && order.elements.length === 3)
  const [first, count, rest] = order.elements
  assert.ok(ts.isSpreadElement(first) && ts.isParenthesizedExpression(first.expression) && ts.isSpreadElement(rest))
  const date = first.expression.expression
  assert.ok(ts.isConditionalExpression(date))
  assert.equal(method(date.condition, 'groupBy', 'includes', 1)[0].getText(), 'GaAcquisitionDimensions.date')
  assert.ok(ts.isArrayLiteralExpression(date.whenTrue) && date.whenTrue.elements.length === 1)
  assert.equal(call(date.whenTrue.elements[0], 'desc', 1)[0].getText(), 'acquisition.date')
  assert.ok(ts.isArrayLiteralExpression(date.whenFalse) && !date.whenFalse.elements.length)
  assert.equal(name(call(count, 'desc', 1)[0]), 'sessions')
  const [filter, column] = step(rest.expression, 'map')
  const [k, predicate] = callback(method(filter, 'groupBy', 'filter', 1)[0])
  assert.ok(ts.isBinaryExpression(predicate) && predicate.operatorToken.getText() === '!==' && name(predicate.left) === k)
  assert.equal(predicate.right.getText(), 'GaAcquisitionDimensions.date')
  const [field, body] = callback(column)
  const [value] = call(body, 'asc', 1)
  assert.ok(ts.isElementAccessExpression(value) && name(value.expression) === 'dimensions' && name(value.argumentExpression) === field)
}

// The proof groups whatever rows the filters keep, so bind the filters as
// written: the project scope first, then each query field on its own column.
const FIELD_FILTERS = {
  channel: 'sql`lower(${acquisition.channelGroup}) = lower(${query.channel})`',
  hostName: 'sql`lower(${acquisition.hostName}) = lower(${query.hostName})`',
  source: 'eq(acquisition.source, query.source)',
  medium: 'eq(acquisition.medium, query.medium)',
}

function filters(handler, values) {
  assert.equal(values.windowFilters.getText(), '[eq(acquisition.projectId, project.id)]', 'GA acquisition must start from this project\u2019s rows')
  const seen = new Set()
  for (const stmt of handler.body.statements) {
    if (!ts.isIfStatement(stmt) || stmt.elseStatement) continue
    const test = stmt.expression
    if (!ts.isBinaryExpression(test) || !ts.isPropertyAccessExpression(test.left) || test.left.expression.getText() !== 'query') continue
    const field = name(test.left.name)
    assert.ok(Object.hasOwn(FIELD_FILTERS, field) && !seen.has(field), 'Unexpected GA acquisition filter on ' + field)
    assert.equal(test.getText(), `query.${field} !== undefined`)
    const [push] = method(stmt.thenStatement.expression ?? stmt.thenStatement, 'filters', 'push', 1)
    assert.equal(push.getText(), FIELD_FILTERS[field], `The ${field} filter must compare its own column`)
    seen.add(field)
  }
  assert.deepEqual([...seen].sort(), Object.keys(FIELD_FILTERS).sort())
}

// Reject extra uses of the collection or builders. A later mutation, alias
// or scope change would invalidate the correspondence between the reads.
function uses(handler) {
  const reads = { groupBy: 5, dimensions: 3, selected: 1, grouped: 2, where: 2, sessions: 3,
    rows: 1, totalSessions: 1, totalRows: 1, order: 1, response: 1 }
  function walk(node) {
    if (ts.isIdentifier(node) && Object.hasOwn(reads, node.text)) {
      const p = node.parent
      if ((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p) || ts.isVariableDeclaration(p)) && p.name === node) return
      if (!ts.isTypeQueryNode(p)) reads[node.text]--
    }
    node.forEachChild(walk)
  }
  walk(handler)
  for (const [id, remaining] of Object.entries(reads)) assert.equal(remaining, 0, 'Unexpected references to ' + id)
}

function model() {
  for (const { tree } of proofSources([{ file }])) {
    const keys = gaAcquisitionDimensionSchema.options
    assert.deepEqual(keys, ['date', 'channelGroup', 'source', 'medium', 'hostName', 'landingPage'])
    assert.deepEqual(Object.keys(gaAcquisitionRowSchema.shape).sort(), [...keys, 'sessions'].sort())
    imported(tree, '@canonry/canonry-contracts', 'gaAcquisitionDimensionSchema', 'gaAcquisitionQuerySchema', 'GaAcquisitionDimensions')
    imported(tree, 'drizzle-orm', 'sql', 'count', 'asc', 'desc')
    const bindings = declarations(tree)
    for (const id of ['undefined', 'Number', 'Object', 'Set']) assert.ok(!bindings.has(id))
    assert.equal(bindings.get('acquisition'), 1)
    assert.ok(tree.statements.some(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === '@canonry/canonry-db'
      && s.importClause.namedBindings.elements.some(i => i.name.text === 'acquisition' && i.propertyName.text === 'gaAcquisitionDaily')))

    const route = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name.text === 'gaAcquisitionRoutes')
    const [path, handler] = method(route.body.statements[0].expression, 'app', 'get', 2)
    assert.equal(path.text, '/projects/:name/ga/acquisition')
    const values = {}
    for (const stmt of handler.body.statements) {
      if (!ts.isVariableStatement(stmt)) continue
      const [id, expr] = declaration(stmt)
      assert.equal(bindings.get(id), 1, id)
      values[id] = expr
    }
    const sites = []
    function callback(node) {
      assert.ok(ts.isArrowFunction(node) && !node.modifiers?.length && node.parameters.length === 1)
      const [p] = node.parameters
      assert.ok(!p.dotDotDotToken && !p.initializer)
      sites.push({ file, start: node.getStart() })
      return [name(p.name), node.body]
    }
    assert.equal(values.query.getText(), 'parsed.data')
    filters(handler, values)
    method(values.parsed, 'gaAcquisitionQuerySchema', 'safeParse', 1)
    selection(values.groupBy, callback)
    aggregation(values, callback)
    ordering(values.order, callback)
    uses(handler)
    const end = handler.body.statements.at(-1)
    assert.ok(ts.isReturnStatement(end) && name(end.expression) === 'response')
    assert.ok(ts.isObjectLiteralExpression(values.response))
    const fields = values.response.properties
    assert.equal(new Set(fields.map(p => name(p.name))).size, fields.length)
    for (const id of ['groupBy', 'totalRows', 'totalSessions', 'rows', 'limit', 'offset']) {
      assert.ok(fields.some(p => ts.isShorthandPropertyAssignment(p) && name(p.name) === id))
    }
    const proof = readFileSync(new URL('./ga-grouping.dfy', import.meta.url), 'utf8')
      .replace('@COLUMNS@', columns(values, keys))
      .replaceAll('@DEFAULT@', JSON.stringify(keys))
    return { proof, sites }
  }
}

export const gaGroupingProof = () => model().proof
export const gaGroupingSites = () => model().sites
