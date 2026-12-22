// Lower pageOf at the stable, ordered Property boundary. The comparator,
// cursor codec, filter fingerprints and JSON lengths are runtime inputs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { MEASUREMENT_PAGE_DEFAULT_LIMIT, measurementOverviewQuerySchema } from '../../packages/contracts/src/measurement-plan-v2.ts'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, method, name } from './syntax.mjs'

const file = 'packages/api-routes/src/measurement-overview.ts'
export const overviewPageLemmas = ['OverviewCursor', 'OverviewFindKey', 'OverviewPage', 'OverviewEnvelope']
const K = ts.SyntaxKind
const operators = new Map([
  [K.PlusToken, '+'], [K.MinusToken, '-'], [K.AmpersandAmpersandToken, '&&'], [K.BarBarToken, '||'],
  [K.LessThanToken, '<'], [K.LessThanEqualsToken, '<='], [K.GreaterThanToken, '>'], [K.GreaterThanEqualsToken, '>='],
  [K.EqualsEqualsEqualsToken, '=='], [K.ExclamationEqualsEqualsToken, '!='],
])

function field(node, owner, key) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  assert.equal(name(node.expression), owner)
  assert.equal(name(node.name), key)
}

function pair(node, op) {
  assert.ok(ts.isBinaryExpression(node) && node.operatorToken.kind === op)
  return [node.left, node.right]
}

function single(stmt) {
  if (!ts.isBlock(stmt)) return stmt
  assert.equal(stmt.statements.length, 1)
  return stmt.statements[0]
}

function rejection(stmt) {
  assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement)
  const action = single(stmt.thenStatement)
  assert.ok(ts.isThrowStatement(action))
  assert.ok(ts.isStringLiteral(call(action.expression, 'validationError', 1)[0]))
  return stmt.expression
}

function fields(node, keys) {
  assert.ok(ts.isObjectLiteralExpression(node))
  const entries = node.properties.map(p => {
    assert.ok(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer))
    return [name(p.name), p.initializer ?? p.name]
  })
  assert.deepEqual(entries.map(([k]) => k).sort(), keys.sort())
  return Object.fromEntries(entries)
}

function size(node, id) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken && name(node.name) === 'length')
  const [value, replacer, spaces] = method(node.expression, 'JSON', 'stringify', 3)
  assert.equal(name(value), id)
  assert.equal(replacer.kind, K.NullKeyword)
  assert.ok(ts.isNumericLiteral(spaces) && Number(spaces.text) === 2)
}

// The only arithmetic here uses array indexes, a parsed limit <= 100,
// and one-step movements. All fit exactly even on a maximum length array.
function expression(node, variables, leaf) {
  if (ts.isParenthesizedExpression(node)) return expression(node.expression, variables, leaf)
  if (ts.isNumericLiteral(node)) {
    const n = Number(node.text)
    assert.ok(Number.isInteger(n) && n <= 0xffffffff)
    return String(n)
  }
  if (ts.isPrefixUnaryExpression(node)) {
    assert.ok(node.operator === K.MinusToken && ts.isNumericLiteral(node.operand))
    return '(-' + expression(node.operand, variables, leaf) + ')'
  }
  if (ts.isBinaryExpression(node)) {
    const op = operators.get(node.operatorToken.kind)
    assert.ok(op)
    return '(' + expression(node.left, variables, leaf) + ' ' + op + ' ' + expression(node.right, variables, leaf) + ')'
  }
  if (ts.isIdentifier(node) && variables.has(node.text)) return variables.get(node.text)
  return leaf(node)
}

function extract(tree) {
  imported(tree, '@canonry/canonry-contracts', 'MEASUREMENT_PAGE_DEFAULT_LIMIT', 'MEASUREMENT_OVERVIEW_DEFAULT_SORT', 'validationError')
  const bindings = declarations(tree)
  for (const id of ['JSON', 'undefined']) assert.ok(!bindings.has(id))
  for (const id of ['pageOf', 'cursorOf', 'validatedCursor', 'legacyCursorOf', 'compareRows',
    'overviewFilterFingerprint', 'measurementOutcomeCounts', 'measurementOverviewRoutes']) assert.equal(bindings.get(id), 1, id)
  const fn = id => tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === id)
  const sites = []
  function parameters(node, count) {
    sites.push({ file, start: node.getStart() })
    assert.ok(!node.modifiers?.length && !node.asteriskToken && node.parameters.length === count)
    return node.parameters.map(p => {
      assert.ok(!p.initializer && !p.questionToken && !p.dotDotDotToken)
      return name(p.name)
    })
  }
  function callback(node, count) {
    assert.ok(ts.isArrowFunction(node))
    return [...parameters(node, count), ts.isParenthesizedExpression(node.body) ? node.body.expression : node.body]
  }

  const page = fn('pageOf')
  const [rows, query, run, revision, evidence] = parameters(page, 5)
  const [sorting, copy, requested, init, resume, slice, project, fit, tail, result] = page.body.statements
  assert.equal(page.body.statements.length, 10)
  for (const [stmt, prop, fallback] of [[sorting, 'sort', 'MEASUREMENT_OVERVIEW_DEFAULT_SORT'], [requested, 'limit', 'MEASUREMENT_PAGE_DEFAULT_LIMIT']]) {
    const [input, other] = pair(declaration(stmt)[1], K.QuestionQuestionToken)
    field(input, query, prop)
    assert.equal(name(other), fallback)
  }
  const [sort] = declaration(sorting)
  const [limit] = declaration(requested)
  const [ordered, order] = declaration(copy)
  assert.ok(ts.isCallExpression(order) && !order.questionDotToken && order.arguments.length === 1)
  assert.ok(ts.isPropertyAccessExpression(order.expression) && !order.expression.questionDotToken && name(order.expression.name) === 'sort')
  const source = order.expression.expression
  assert.ok(ts.isArrayLiteralExpression(source) && source.elements.length === 1 && ts.isSpreadElement(source.elements[0]))
  assert.equal(name(source.elements[0].expression), rows)
  const [left, right, compare] = callback(order.arguments[0], 2)
  assert.ok(![left, right].includes(sort))
  assert.deepEqual(call(compare, 'compareRows', 3).map(name), [left, right, sort])

  const terms = {}
  assert.ok(ts.isVariableStatement(init) && (init.declarationList.flags & ts.NodeFlags.Let))
  assert.equal(init.declarationList.declarations.length, 1)
  const [start] = init.declarationList.declarations
  const offset = name(start.name)
  const numeric = (n, vars = []) => expression(n, new Map(vars), () => assert.fail('Unsupported page arithmetic'))
  terms.first = numeric(start.initializer)
  assert.ok(ts.isIfStatement(resume) && !resume.elseStatement && ts.isBlock(resume.thenStatement))
  const [test, unset] = pair(resume.expression, K.ExclamationEqualsEqualsToken)
  field(test, query, 'cursor')
  assert.equal(name(unset), 'undefined')
  terms.present = 'present'
  const [read, stale, seek, missing, update] = resume.thenStatement.statements
  assert.equal(resume.thenStatement.statements.length, 5)
  const [cursor, validate] = declaration(read)
  assert.deepEqual(call(validate, 'validatedCursor', 2).map(name), [query, revision])
  const [index, choose] = declaration(seek)
  assert.ok(ts.isConditionalExpression(choose) && ts.isConditionalExpression(choose.whenTrue))
  function cursorTest(n) {
    assert.ok(ts.isBinaryExpression(n))
    const op = operators.get(n.operatorToken.kind)
    assert.ok(op === '==' || op === '!=')
    if (n.right.kind === K.NullKeyword) {
      assert.equal(name(n.left), cursor)
      return op === '==' ? '!modern' : 'modern'
    }
    if (name(n.right) === 'undefined') {
      field(n.left, query, 'sort')
      return op === '==' ? 'implicitSort' : '!implicitSort'
    }
    field(n.left, cursor, 'evidenceFingerprint')
    assert.equal(name(n.right), evidence)
    return op === '==' ? 'current' : '!current'
  }
  const check = rejection(stale)
  assert.ok(ts.isBinaryExpression(check))
  const connect = operators.get(check.operatorToken.kind)
  assert.ok(connect === '&&' || connect === '||')
  terms.stale = '(' + cursorTest(check.left) + ' ' + connect + ' ' + cursorTest(check.right) + ')'
  terms.old = cursorTest(choose.condition)
  terms.defaultSort = cursorTest(choose.whenTrue.condition)
  terms.unsupported = numeric(choose.whenTrue.whenFalse)
  const [legacy, match] = callback(method(choose.whenTrue.whenTrue, ordered, 'findIndex', 1)[0], 1)
  const [encoded, token] = pair(match, K.EqualsEqualsEqualsToken)
  assert.notEqual(legacy, query)
  assert.equal(name(call(encoded, 'legacyCursorOf', 1)[0]), legacy)
  field(token, query, 'cursor')
  const [row, keyTest] = callback(method(choose.whenFalse, ordered, 'findIndex', 1)[0], 1)
  assert.notEqual(row, cursor)
  terms.matches = expression(keyTest, new Map(), n => {
    const owner = name(n.expression)
    assert.ok(owner === row || owner === cursor)
    field(n, owner, 'targetKey')
    return owner === row ? 'rows[0]' : 'key'
  })
  terms.missing = numeric(rejection(missing), [[index, 'pos']])
  assert.ok(ts.isExpressionStatement(update))
  const [dest, advance] = pair(update.expression, K.EqualsToken)
  assert.equal(name(dest), offset)
  terms.after = numeric(advance, [[index, 'pos']])

  const [selected, range] = declaration(slice)
  const [begin, end] = method(range, ordered, 'slice', 2)
  const bounds = [[offset, 'offset'], [limit, 'limit']]
  terms.begin = numeric(begin, bounds)
  terms.end = numeric(end, bounds)
  const [items, mapping] = declaration(project)
  assert.ok(ts.isConditionalExpression(mapping) && name(mapping.whenFalse) === selected)
  field(mapping.condition, query, 'compact')
  const [item, projected] = callback(method(mapping.whenTrue, selected, 'map', 1)[0], 1)
  assert.ok(ts.isObjectLiteralExpression(projected) && projected.properties.length === 2)
  const [copyRow, strip] = projected.properties
  assert.ok(ts.isSpreadAssignment(copyRow) && name(copyRow.expression) === item)
  assert.ok(ts.isPropertyAssignment(strip) && name(strip.name) === 'providers')
  assert.ok(ts.isArrayLiteralExpression(strip.initializer) && !strip.initializer.elements.length)

  assert.ok(ts.isIfStatement(fit) && !fit.elseStatement && ts.isBlock(fit.thenStatement))
  field(fit.expression, query, 'compact')
  terms.compact = 'compact'
  const [loop, oversize] = fit.thenStatement.statements
  assert.ok(fit.thenStatement.statements.length === 2 && ts.isWhileStatement(loop))
  const pop = single(loop.statement)
  assert.ok(ts.isExpressionStatement(pop))
  method(pop.expression, items, 'pop', 0)
  function budget(n) {
    return expression(n, new Map(), p => {
      if (ts.isIdentifier(p.expression)) {
        field(p, items, 'length')
        return '|items|'
      }
      size(p, items)
      return 'chars(|items|)'
    })
  }
  terms.trim = budget(loop.expression)
  terms.reject = budget(rejection(oversize))
  const [last, at] = declaration(tail)
  terms.last = numeric(method(at, items, 'at', 1)[0])
  assert.ok(ts.isReturnStatement(result))
  const out = fields(result.expression, ['page', 'outcomes'])
  assert.equal(name(call(out.outcomes, 'measurementOutcomeCounts', 1)[0]), ordered)
  const values = fields(out.page, ['items', 'nextCursor', 'totalEstimate'])
  assert.equal(name(values.items), items)
  const lengths = n => {
    assert.ok(ts.isPropertyAccessExpression(n) && !n.questionDotToken && name(n.name) === 'length')
    const id = name(n.expression)
    assert.ok([ordered, items, selected].includes(id))
    return id === ordered ? '|rows|' : id === items ? '|items|' : '|selected|'
  }
  terms.total = lengths(values.totalEstimate)
  const next = values.nextCursor
  assert.ok(ts.isConditionalExpression(next) && next.whenTrue.kind === K.NullKeyword)
  const [anchor, direction, runId, filters, version, stamp] = call(next.whenFalse, 'cursorOf', 6)
  assert.deepEqual([anchor, direction, runId, version, stamp].map(name), [last, sort, run, revision, evidence])
  assert.equal(name(call(filters, 'overviewFilterFingerprint', 1)[0]), query)
  terms.done = expression(next.condition, new Map([[last, 'last'], ['undefined', '[]']]), n => {
    const [i] = method(n, ordered, 'at', 1)
    return 'OverviewAt(rows, ' + expression(i, new Map(bounds), lengths) + ')'
  })

  const route = fn('measurementOverviewRoutes').body.statements.at(-1)
  assert.ok(ts.isExpressionStatement(route))
  const handler = route.expression.arguments.at(-1)
  assert.ok(ts.isArrowFunction(handler) && ts.isBlock(handler.body))
  assert.equal(handler.body.statements.length, 9)
  const [, parse, , , , build, , guard, send] = handler.body.statements
  const [input] = declaration(parse)
  const [response] = declaration(build)
  assert.ok(ts.isReturnStatement(send))
  assert.equal(name(method(send.expression, 'measurementOverviewResponseSchema', 'parse', 1)[0]), response)
  terms.metadata = expression(rejection(guard), new Map(), n => {
    if (ts.isIdentifier(n.expression)) {
      field(n, input, 'compact')
      return 'compact'
    }
    size(n, response)
    return 'size'
  })
  return { sites, terms }
}

function model() {
  assert.equal(MEASUREMENT_PAGE_DEFAULT_LIMIT, 50)
  const limits = measurementOverviewQuerySchema.shape.limit.unwrap()
  assert.ok(limits.isInt && limits.minValue >= 0 && limits.maxValue === 100)
  for (const { tree } of proofSources([{ file }])) return extract(tree)
}

export function overviewPageSites() {
  return model().sites
}

export function overviewPageProof() {
  const { terms } = model()
  return readFileSync(new URL('./overview-pages.dfy', import.meta.url), 'utf8').replace(/@(\w+)/g, (_, key) => {
    assert.ok(Object.hasOwn(terms, key), key)
    return terms[key]
  })
}
