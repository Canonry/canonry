// Lower the read predicates, keyset bounds, candidate filter, guarded update
// and completion fence. Trust Drizzle/SQLite ordering, LIMIT, atomicity and
// affected-row counts, exact counters and stable inputs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { WEB_ANALYTICS_OTHER_LANDING_PAGES, WEB_ANALYTICS_UNKNOWN_LANDING_PAGE } from '../../packages/contracts/src/web-analytics.ts'
import * as schema from '../../packages/db/src/schema.ts'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, method, name } from './syntax.mjs'

const file = 'packages/db/src/landing-paths.ts'
export const repairLemmas = [
  'RepairSelection', 'RepairPageSize', 'RepairCursor', 'RepairCompareSwap', 'RepairReservation', 'RepairReplay',
  'RepairPage', 'RepairHistory', 'RepairMissedPage', 'RepairFence',
]

function exact(node, text) {
  assert.equal(node.getText(), text)
}

function block(node, size) {
  assert.ok(ts.isBlock(node))
  assert.equal(node.statements.length, size)
  return node.statements
}

function local(stmt, id) {
  const [key, value] = declaration(stmt)
  assert.equal(key, id)
  return value
}

function branch(stmt) {
  assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement)
  return stmt.expression
}

function result(stmt) {
  assert.ok(ts.isReturnStatement(stmt))
  return stmt.expression
}

function fields(obj, keys) {
  assert.ok(ts.isObjectLiteralExpression(obj))
  assert.deepEqual(obj.properties.map(p => {
    assert.ok(ts.isPropertyAssignment(p))
    return name(p.name)
  }), keys)
  return obj.properties.map(p => p.initializer)
}

// Unpack a fluent query, accepting only the named steps in this order.
function chain(node, root, steps) {
  const args = {}
  for (const step of steps.toReversed()) {
    assert.ok(ts.isCallExpression(node) && !node.questionDotToken)
    assert.ok(ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken)
    assert.equal(name(node.expression.name), step)
    assert.equal(node.arguments.length, step === 'get' || step === 'run' || step === 'all' ? 0 : 1)
    args[step] = node.arguments[0]
    node = node.expression.expression
  }
  assert.equal(name(node), root)
  return args
}

function lower(node, terms) {
  const read = child => lower(child, terms)
  const text = node.getText()
  if (Object.hasOwn(terms, text)) return terms[text]
  if (ts.isParenthesizedExpression(node)) return read(node.expression)
  if (ts.isConditionalExpression(node)) {
    return '(if ' + read(node.condition) + ' then ' + read(node.whenTrue) + ' else ' + read(node.whenFalse) + ')'
  }
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return '!(' + read(node.operand) + ')'
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.getText()
    assert.ok(['===', '!==', '&&', '||', '>', '<', '>=', '<=', '-'].includes(op))
    return '(' + read(node.left) + ' ' + (op === '===' ? '==' : op === '!==' ? '!=' : op) + ' ' + read(node.right) + ')'
  }
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken, text)
  const fn = name(node.expression)
  if (fn === 'and') {
    assert.ok(node.arguments.length)
    return '(' + node.arguments.map(read).join(' && ') + ')'
  }
  if (fn === 'isNull') return '(' + read(call(node, fn, 1)[0]) + ' == RepairNone)'
  const op = { gt: '>', lt: '<', lte: '<=', eq: '==' }[fn]
  assert.ok(op, text)
  const [a, b] = call(node, fn, 2).map(read)
  // SQL equality never matches a null operand, even another null.
  const nonNull = [a, b].filter(x => x.endsWith('.key')).map(x => x + ' != RepairNone && ').join('')
  return '(' + nonNull + a + ' ' + op + ' ' + b + ')'
}

function sources(tree) {
  assert.ok(!declarations(tree).has('Number') && !declarations(tree).has('undefined'))
  assert.notEqual(WEB_ANALYTICS_OTHER_LANDING_PAGES, WEB_ANALYTICS_UNKNOWN_LANDING_PAGE)
  const tables = {
    'ga-traffic-paths': 'gaTrafficSnapshots', 'ga-ai-referral-paths': 'gaAiReferrals',
    'ga-acquisition-paths': 'gaAcquisitionDaily', 'ga-lead-event-paths': 'gaLeadEventsDaily',
    'web-analytics-referral-paths': 'webAnalyticsAiReferrals',
  }
  imported(tree, './schema.js', 'dataRepairCompletions', ...Object.values(tables))
  imported(tree, 'drizzle-orm', 'and', 'asc', 'desc', 'eq', 'gt', 'inArray', 'isNull', 'lt', 'lte', 'notInArray', 'sql')
  imported(tree, '@canonry/canonry-contracts', 'gaLeadAttributionScopeSchema', 'normalizeUrlPath',
    'URL_PATH_NORMALIZATION_VERSION', 'WEB_ANALYTICS_OTHER_LANDING_PAGES', 'WEB_ANALYTICS_UNKNOWN_LANDING_PAGE')
  function binding(id) {
    assert.equal(declarations(tree).get(id), 1, id)
    return local(tree.statements.find(s => ts.isVariableStatement(s) && s.declarationList.declarations[0].name.text === id), id)
  }
  const map = binding('tables')
  assert.ok(ts.isObjectLiteralExpression(map))
  assert.equal(map.properties.length, Object.keys(tables).length)
  assert.deepEqual(Object.fromEntries(map.properties.map(p => {
    assert.ok(ts.isPropertyAssignment(p) && ts.isStringLiteral(p.name))
    const id = name(p.initializer)
    const table = schema[id]
    assert.ok(table.id.primary && table.id.notNull && table.id.dataType === 'string')
    assert.ok(table.projectId.notNull && table.landingPage.notNull)
    return [p.name.text, id]
  })), tables)
  assert.ok(schema.gaLeadEventsDaily.attributionScope.notNull && schema.dataRepairCompletions.name.primary)
  const names = binding('landingPathRepairNames')
  assert.ok(ts.isAsExpression(names))
  exact(names.expression, 'Object.keys(tables)')
  for (const id of ['PATH_REPAIR_PAGE_SIZE', 'STARTUP_REPAIR_PAGE_SIZE']) {
    const size = binding(id)
    assert.ok(ts.isNumericLiteral(size) && Number.isSafeInteger(+size.text) && +size.text > 0)
  }
}

function eligibility([lead, web, fallback]) {
  const kind = { name: 't', "'ga-lead-event-paths'": 'RepairLead', "'web-analytics-referral-paths'": 'RepairWeb' }
  const condition = lower(branch(lead), kind)
  const check = lower(result(block(lead.thenStatement, 1)[0]), {
    'gaLeadEventsDaily.attributionScope': 'r.landing',
    "gaLeadAttributionScopeSchema.enum['landing-page']": 'true',
  })
  const bucket = lower(branch(web), kind)
  const [path, list] = call(result(block(web.thenStatement, 1)[0]), 'notInArray', 2)
  exact(path, 'webAnalyticsAiReferrals.landingPage')
  assert.ok(ts.isArrayLiteralExpression(list) && list.elements.length)
  const values = list.elements.map(item => lower(item, { WEB_ANALYTICS_OTHER_LANDING_PAGES: '0', WEB_ANALYTICS_UNKNOWN_LANDING_PAGE: '1' }))
  exact(result(fallback), 'undefined')
  return 'if ' + condition + ' then ' + check + ' else if ' + bucket + ' then r.raw !in {' + values.join(',') + '} else true'
}

function scan(steps, out, callback) {
  const [table, size, invalid, eligible, scope, last, empty, cursor, examined, updated, loop, totals] = steps
  exact(local(table, 'table'), 'tables[name]')
  exact(local(size, 'pageSize'), 'opts?.pageSize ?? PATH_REPAIR_PAGE_SIZE')
  out.INVALID = lower(branch(invalid), { 'Number.isSafeInteger(pageSize)': 'safe', pageSize: 'size', 0: '0' })
  assert.ok(ts.isThrowStatement(invalid.thenStatement))
  exact(local(eligible, 'eligible'), 'eligibility(name)')
  const project = local(scope, 'projectScope')
  const [policy, filter] = call(project, 'and', 2)
  exact(policy, 'eligible')
  assert.ok(ts.isConditionalExpression(filter))
  exact(filter.whenTrue, 'undefined')
  exact(filter.whenFalse, 'sql`+${table.projectId} = ${opts.projectId}`')
  out.SCOPE = 'RepairEligible(t,r) && (' + lower(filter.condition, {
    'opts?.projectId': 'project', undefined: 'RepairNone',
  }) + ' || project == RepairSome(r.project))'
  const bound = local(last, 'lastId')
  assert.ok(ts.isPropertyAccessExpression(bound) && bound.questionDotToken && name(bound.name) === 'id')
  const high = chain(bound.expression, 'db', ['select', 'from', 'where', 'orderBy', 'limit', 'get'])
  exact(fields(high.select, ['id'])[0], 'table.id')
  exact(high.from, 'table')
  exact(high.where, 'projectScope')
  exact(high.orderBy, 'desc(table.id)')
  exact(high.limit, '1')
  exact(branch(empty), 'lastId === undefined')
  exact(result(empty.thenStatement), '{ examined: 0, updated: 0, unchanged: 0 }')
  exact(cursor, 'let cursor: string | undefined')
  exact(examined, 'let examined = 0')
  exact(updated, 'let updated = 0')
  assert.ok(ts.isForStatement(loop) && !loop.initializer && !loop.condition && !loop.incrementor)
  const [rows, count, changes, transaction, short, advance, end, pause] = block(loop.statement, 8)
  const page = chain(local(rows, 'rows'), 'db', ['select', 'from', 'where', 'orderBy', 'limit', 'all'])
  const columns = ['id', 'projectId', 'landingPage', 'landingPageNormalized']
  fields(page.select, columns).forEach((v, i) => exact(v, 'table.' + columns[i]))
  exact(page.from, 'table')
  exact(page.orderBy, 'asc(table.id)')
  exact(page.limit, 'pageSize')
  const [within, upper, lowerBound] = call(page.where, 'and', 3)
  exact(within, 'projectScope')
  assert.ok(ts.isConditionalExpression(lowerBound))
  exact(lowerBound.whenTrue, 'undefined')
  const ranks = { 'table.id': 'r.id', lastId: 'last', cursor: 'cursor.value' }
  out.SELECT = 'RepairScope(t,r,project) && ' + lower(upper, ranks) + ' && (' +
    lower(lowerBound.condition, { cursor: 'cursor', undefined: 'RepairNone' }) + ' || ' + lower(lowerBound.whenFalse, ranks) + ')'
  exact(count, 'examined += rows.length')
  write(changes, transaction, out, callback)
  out.SHORT = lower(branch(short), { 'rows.length': 'n', pageSize: 'cap' })
  exact(short.thenStatement, 'break')
  exact(advance, 'cursor = rows.at(-1)!.id')
  out.END = lower(branch(end), { cursor: 'cursor', lastId: 'last' })
  exact(end.thenStatement, 'break')
  exact(pause, 'await yieldToEventLoop()')
  const obj = result(totals)
  assert.ok(ts.isObjectLiteralExpression(obj) && obj.properties.length === 3)
  const [read, done, rest] = obj.properties
  exact(read, 'examined')
  exact(done, 'updated')
  assert.ok(ts.isPropertyAssignment(rest) && name(rest.name) === 'unchanged')
  out.UNCHANGED = lower(rest.initializer, { examined: 'counts.examined', updated: 'counts.updated' })
}

function write(changes, transaction, out, callback) {
  const [map] = method(local(changes, 'changes'), 'rows', 'flatMap', 1)
  const [next, change] = callback(map, ['row'], 2)
  exact(local(next, 'next'), 'normalizeUrlPath(row.landingPage)')
  const choice = result(change)
  assert.ok(ts.isConditionalExpression(choice))
  out.SKIP = lower(choice.condition, { next: 'a.goal', null: 'RepairNone', 'row.landingPageNormalized': 'a.seen.key' })
  exact(choice.whenTrue, '[]')
  exact(choice.whenFalse, '[{ row, next }]')
  const counters = { 'changes.length': 'RepairChanges(xs)', 'written': 'RepairWritten(t,xs)', '0': '0' }
  out.TRANSACT = lower(branch(transaction), counters)
  const [commit, update, conflict] = block(transaction.thenStatement, 3)
  // The marker read and the writes share one snapshot only under the write lock.
  const [tx, behavior] = method(local(commit, 'written'), 'db', 'transaction', 2)
  exact(behavior, "{ behavior: 'immediate' }")
  const [read, guard, start, each, end] = callback(tx, ['tx'], 5)
  completionRead(read, 'tx')
  out.NEWER = lower(branch(guard), {
    completed: 'marker.RepairSome?', 'completed.version': 'marker.value', URL_PATH_NORMALIZATION_VERSION: 'a.version',
  })
  exact(result(guard.thenStatement), '0')
  exact(start, 'let written = 0')
  assert.ok(ts.isForOfStatement(each) && !each.awaitModifier)
  exact(each.initializer, 'const { row, next }')
  exact(each.expression, 'changes')
  const [increment] = block(each.statement, 1)
  assert.ok(ts.isExpressionStatement(increment) && ts.isBinaryExpression(increment.expression))
  const { left, operatorToken, right } = increment.expression
  exact(left, 'written')
  assert.equal(operatorToken.kind, ts.SyntaxKind.PlusEqualsToken)
  assert.ok(ts.isPropertyAccessExpression(right) && !right.questionDotToken && name(right.name) === 'changes')
  const sql = chain(right.expression, 'tx', ['update', 'set', 'where', 'run'])
  exact(sql.update, 'table')
  out.SET = lower(fields(sql.set, ['landingPageNormalized'])[0], { next: 'a.goal', 'row.landingPageNormalized': 'a.seen.key' })
  out.MATCH = lower(sql.where, {
    eligible: 'RepairEligible(t,a.live)', null: 'RepairNone',
    'table.id': 'a.live.id', 'row.id': 'a.seen.id',
    'table.projectId': 'a.live.project', 'row.projectId': 'a.seen.project',
    'table.landingPage': 'a.live.raw', 'row.landingPage': 'a.seen.raw',
    'table.landingPageNormalized': 'a.live.key', 'row.landingPageNormalized': 'a.seen.key',
  })
  exact(result(end), 'written')
  exact(update, 'updated += written')
  out.CONFLICT = lower(branch(conflict), counters)
  exact(conflict.thenStatement, 'opts?.onConflict?.()')
}

function completionRead(read, owner) {
  const order = owner === 'tx' ? ['orderBy'] : []
  const receipt = chain(local(read, 'completed'), owner, ['select', 'from', 'where', ...order, 'get'])
  exact(fields(receipt.select, ['version'])[0], 'dataRepairCompletions.version')
  exact(receipt.from, 'dataRepairCompletions')
  if (owner === 'tx') {
    const [column, names] = call(receipt.where, 'inArray', 2)
    exact(column, 'dataRepairCompletions.name')
    exact(names, '[name, `${name}:started`]')
    exact(receipt.orderBy, 'desc(dataRepairCompletions.version)')
  } else exact(receipt.where, 'eq(dataRepairCompletions.name, name)')
}

function upsertGuard(data, statement, id, values) {
  const [version, time] = fields(local(data, id), ['version', 'completedAt'])
  exact(version, 'URL_PATH_NORMALIZATION_VERSION')
  exact(time, 'new Date().toISOString()')
  const upsert = chain(statement, 'db', ['insert', 'values', 'onConflictDoUpdate', 'run'])
  exact(upsert.insert, 'dataRepairCompletions')
  exact(upsert.values, values)
  const [target, set, where] = fields(upsert.onConflictDoUpdate, ['target', 'set', 'setWhere'])
  exact(target, 'dataRepairCompletions.name')
  exact(set, id)
  return lower(where, { 'dataRepairCompletions.version': 'live.value', URL_PATH_NORMALIZATION_VERSION: 'version' })
}

function startup([read, skip, started, reserve, refused, latch, pass, publish, done], out, callback) {
  completionRead(read, 'db')
  out.CURRENT = lower(branch(skip), {
    completed: 'seen.RepairSome?', 'completed.version': 'seen.value', URL_PATH_NORMALIZATION_VERSION: 'version',
  })
  exact(result(skip.thenStatement), 'null')
  out.RESERVE = upsertGuard(started, local(reserve, 'reserved'), 'started', '{ name: `${name}:started`, ...started }')
  out.REFUSED = lower(branch(refused), { 'reserved.changes': 'changes', 0: '0' })
  exact(result(refused.thenStatement), 'null')
  exact(latch, 'const pass = { conflicted: false }')
  const run = local(pass, 'result')
  assert.ok(ts.isAwaitExpression(run))
  const [db, key, opts] = call(run.expression, 'repairStoredPaths', 3)
  exact(db, 'db')
  exact(key, 'name')
  const [size, notify] = fields(opts, ['pageSize', 'onConflict'])
  exact(size, 'STARTUP_REPAIR_PAGE_SIZE')
  const [record] = callback(notify, [], 1)
  assert.ok(ts.isExpressionStatement(record) && ts.isBinaryExpression(record.expression))
  exact(record.expression.left, 'pass.conflicted')
  assert.equal(record.expression.operatorToken.kind, ts.SyntaxKind.EqualsToken)
  out.LATCH = lower(record.expression.right, { true: 'true', false: 'false' })
  out.PUBLISH = lower(branch(publish), { 'pass.conflicted': 'conflicted' })
  const [completion, mark] = block(publish.thenStatement, 2)
  assert.ok(ts.isExpressionStatement(mark))
  out.OLDER = upsertGuard(completion, mark.expression, 'completion', '{ name, ...completion }')
  exact(result(done), 'result')
}

function extract() {
  const sites = []
  const out = {}
  for (const { tree } of proofSources([{ file }])) {
    sources(tree)
    function body(fn, args, size) {
      assert.deepEqual(fn.parameters.map(param => {
        assert.ok(!param.initializer && !param.dotDotDotToken)
        return name(param.name)
      }), args)
      sites.push({ file, start: fn.getStart(tree) })
      return block(fn.body, size)
    }
    function callback(fn, args, size) {
      assert.ok(ts.isArrowFunction(fn) && !fn.modifiers?.length)
      return body(fn, args, size)
    }
    function owner(id, args, size) {
      assert.equal(declarations(tree).get(id), 1, id)
      const fn = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name.text === id)
      assert.ok(!fn.asteriskToken && Boolean(fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) === (id !== 'eligibility'))
      return body(fn, args, size)
    }
    out.ELIGIBLE = eligibility(owner('eligibility', ['name'], 3))
    scan(owner('repairStoredPaths', ['db', 'name', 'opts'], 12), out, callback)
    startup(owner('repairLandingPathsOnStartup', ['db', 'name'], 9), out, callback)
  }
  return { sites, out }
}

export function repairSites() {
  return extract().sites
}

export function repairProof() {
  const { out } = extract()
  const model = readFileSync(new URL('./landing-repair.dfy', import.meta.url), 'utf8')
  const used = new Set()
  const code = model.replace(/@([A-Z]+)@/g, (_, key) => {
    assert.ok(Object.hasOwn(out, key), key)
    used.add(key)
    return out[key]
  })
  assert.equal(used.size, Object.keys(out).length)
  return code
}
