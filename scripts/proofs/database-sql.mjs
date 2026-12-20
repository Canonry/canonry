// Derive the job-state transition from the SQL actually assigned by settleJobs.
// Accept only a CASE over non-null integer counters, their sum and zero. Fail
// closed on other SQL, mixed nullable columns or an unrecognized update shape.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { RunStatuses } from '../../packages/contracts/src/run.ts'
import { SeoRunStatuses } from '../../packages/contracts/src/seo.ts'
import { scheduledRefreshes, sentimentJobs, sentimentSettings, sentimentWorkItems } from '../../packages/db/src/schema.ts'
import { currentSeoTaskCondition } from '../../packages/db/src/seo-repository.ts'
import { seoTasks } from '../../packages/db/src/seo-schema.ts'
import { webflowSnapshotRuns } from '../../packages/db/src/webflow-snapshot-schema.ts'
import { query } from './query.mjs'

const counters = ['pendingItems', 'runningItems', 'completedItems', 'failedItems', 'canceledItems']

function constant(tree, name) {
  const declarations = tree.statements.filter(s => ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Const))
    .flatMap(s => [...s.declarationList.declarations])
    .filter(d => ts.isIdentifier(d.name) && d.name.text === name)
  assert.equal(declarations.length, 1, name)
  return declarations[0].initializer
}

// Only interpolation may introduce a column. Preserve the order of all terms.
function template(node) {
  assert.ok(ts.isTaggedTemplateExpression(node) && ts.isIdentifier(node.tag) && node.tag.text === 'sql')
  const { template } = node
  assert.ok(ts.isTemplateExpression(template))
  const fragment = text => {
    assert.ok(!text.includes('$'), 'Unexpected SQL variable')
    return text
  }
  let sql = fragment(template.head.text)
  for (const { expression, literal } of template.templateSpans) {
    if (ts.isIdentifier(expression) && expression.text === 'jobItemTotal') {
      sql += '$total'
    } else {
      assert.ok(ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)
        && expression.expression.text === 'sentimentJobs' && !expression.questionDotToken)
      const key = expression.name.text
      assert.ok(counters.includes(key) || key === 'state', 'Unexpected column ' + key)
      const column = sentimentJobs[key]
      assert.equal(column.notNull, true)
      assert.equal(column.columnType, key === 'state' ? 'SQLiteText' : 'SQLiteInteger')
      assert.equal(column.name, key.replace(/Items$/, '_items'))
      sql += '$' + key
    }
    sql += fragment(literal.text)
  }
  return sql.trim().replace(/\s+/g, ' ')
}

function call(tree, node, name, arity) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken)
  assert.equal(node.expression.getText(tree), name)
  assert.equal(node.arguments.length, arity)
  return [...node.arguments]
}

function method(node, name, arity) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken && ts.isPropertyAccessExpression(node.expression))
  assert.ok(!node.expression.questionDotToken)
  assert.equal(node.expression.name.text, name)
  assert.equal(node.arguments.length, arity)
  return [node.expression.expression, ...node.arguments]
}

function updateGuard(tree) {
  const matches = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === 'settleJobs')
  assert.equal(matches.length, 1)
  const statements = matches[0].body.statements
  assert.equal(statements.length, 2)
  const [empty, update] = statements
  assert.ok(ts.isIfStatement(empty) && !empty.elseStatement && ts.isReturnStatement(empty.thenStatement) && !empty.thenStatement.expression)
  assert.equal(empty.expression.getText(tree), '!jobIds.length')
  const [where] = method(update.expression, 'run', 0)
  const [set, predicate] = method(where, 'where', 1)
  const [target, values] = method(set, 'set', 1)
  const [table] = call(tree, target, 'db.update', 1)
  assert.equal(table.getText(tree), 'sentimentJobs')
  assert.ok(ts.isObjectLiteralExpression(values) && values.properties.every(ts.isPropertyAssignment))
  assert.deepEqual(values.properties.map(p => [p.name.getText(tree), p.initializer.getText(tree)]),
    [['state', 'jobStateFromCounts'], ['updatedAt', 'now']])
  const [selection, guard] = call(tree, predicate, 'and', 2)
  assert.deepEqual(call(tree, selection, 'inArray', 2).map(n => n.getText(tree)), ['sentimentJobs.id', 'jobIds'])
  const match = /^\$state <> '([a-z]+)'$/.exec(template(guard))
  assert.ok(match, 'Unsupported SQL update guard')
  return match[1]
}

function derive(tree) {
  const untouched = updateGuard(tree)
  const sum = template(constant(tree, 'jobItemTotal'))
  assert.match(sum, /^\(\$[a-z]+Items(?: \+ \$[a-z]+Items)*\)$/)
  const sql = template(constant(tree, 'jobStateFromCounts'))
  const branches = /^CASE ((?:WHEN \$[a-z]+Items (?:= \$total|> 0) THEN '[a-z]+' )+)ELSE '([a-z]+)' END$/.exec(sql)
  assert.ok(branches, 'Unsupported SQL job-state CASE')
  const parameters = counters.map(key => key + ': number').join(', ')
  const lines = [
    'function sentimentJobState(state: string, ' + parameters + '): string {',
    '  if (state === "' + untouched + '") return state',
    '  const total = ' + sum.replaceAll('$', ''),
  ]
  const arms = /WHEN \$([a-z]+Items) (= \$total|> 0) THEN '([a-z]+)' /g
  for (const [, column, test, value] of branches[1].matchAll(arms)) {
    lines.push('  if (' + column + (test === '> 0' ? ' > 0' : ' === total') + ') return "' + value + '"')
  }
  lines.push('  return "' + branches[2] + '"', '}')
  return lines.join('\n')
}

// Lower the write predicates directly from the Drizzle call chain. A nullable
// column compared to a non-null parameter never matches SQL NULL. Only allow
// this direction of equality. Other three-valued comparisons need their own
// translation. A monotonic cursor also uses a strict integer comparison.
function guardedWrite(tree, owner, operation, table) {
  const scope = owner ? tree.statements.find(s => ts.isClassDeclaration(s) && s.name?.text === owner).members : tree.statements
  const functions = scope.filter(n => (ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name?.text === operation)
  assert.equal(functions.length, 1, operation)
  const writes = []
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'update' && node.arguments[0]?.getText(tree) === table) {
      writes.push(node)
    }
    node.forEachChild(visit)
  }
  visit(functions[0].body)
  assert.equal(writes.length, 1, operation)
  const [target] = writes
  method(target, 'update', 1)
  const set = target.parent.parent
  const [updated, values] = method(set, 'set', 1)
  assert.equal(updated, target)
  const [assigned, where] = method(set.parent.parent, 'where', 1)
  assert.equal(assigned, set)
  return { values, where }
}

function writeRule({ file, name, owner, operation, table, columns, args, assignment, ensures }) {
  return {
    name, file, ensures,
    // The model's parameters are the registry's own columns and arguments, in order.
    parameters: [...columns, ...Object.values(args).map(([variable]) => variable)],
    derive(tree) {
      const { values, where } = guardedWrite(tree, owner, operation, table)
      assert.ok(ts.isObjectLiteralExpression(values) && values.properties.every(ts.isPropertyAssignment))
      if (assignment) {
        assert.deepEqual(values.properties.map(p => [p.name.getText(tree), p.initializer.getText(tree)]), [assignment])
      }
      const schema = { scheduledRefreshes, sentimentSettings, sentimentWorkItems, seoTasks, webflowSnapshotRuns }[table]
      const parameters = columns.map(key => {
        const column = schema[key]
        assert.ok(['SQLiteText', 'SQLiteInteger'].includes(column.columnType), key)
        return key + ': ' + column.dataType + (column.notNull ? '' : ' | null')
      })
      for (const [variable, type] of Object.values(args)) parameters.push(variable + ': ' + type)
      assert.ok(ts.isCallExpression(where) && where.expression.getText(tree) === 'and' && !where.questionDotToken)
      const terms = where.arguments.map(node => {
        assert.ok(ts.isCallExpression(node) && !node.questionDotToken)
        const op = node.expression.getText(tree)
        const [left, right] = node.arguments
        const key = columns.find(k => left.getText(tree) === table + '.' + k)
        assert.ok(key, 'Unknown DB column in ' + name)
        if (op === 'isNull' && node.arguments.length === 1) return key + ' === null'
        assert.ok(node.arguments.length === 2 && (op === 'eq' || (op === 'lt' && schema[key].dataType === 'number' && schema[key].notNull)))
        const raw = right.getText(tree)
        let value = args[raw]?.[0]
        if (ts.isStringLiteral(right)) value = JSON.stringify(right.text)
        if (raw === 'RunStatuses.running') value = JSON.stringify(RunStatuses.running)
        if (raw === 'SeoRunStatuses.running') value = JSON.stringify(SeoRunStatuses.running)
        assert.ok(typeof value === 'string', 'Unknown bound value ' + raw)
        return key + (op === 'eq' ? ' === ' : ' < ') + value
      })
      assert.ok(terms.length)
      return 'function ' + name + '(' + parameters.join(', ') + '): boolean {\n  return ' + terms.join(' && ') + '\n}'
    },
  }
}

const leaseGuard = ['!outcome === (id !== requested || leaseOwner !== owner || status !== "running")']
const leaseColumns = ['id', 'status', 'leaseOwner']
const sentimentFile = 'packages/db/src/sentiment-repository.ts'
const writes = [
  ...['releaseWork', 'failWork', 'recordProviderRefusal'].map(operation => writeRule({
    owner: 'SentimentRepository', file: sentimentFile, operation, name: operation + 'Predicate',
    table: 'sentimentWorkItems', columns: leaseColumns, ensures: leaseGuard,
    args: { 'input.workItemId': ['requested', 'string'], 'input.owner': ['owner', 'string'] },
  })),
  writeRule({
    owner: 'SeoRepository', file: 'packages/db/src/seo-repository.ts', operation: 'renew', name: 'renewSeoPredicate',
    table: 'seoTasks', columns: leaseColumns, ensures: leaseGuard,
    args: { taskId: ['requested', 'string'], owner: ['owner', 'string'] },
  }),
  writeRule({
    owner: 'WebflowSnapshotRepository', file: 'packages/db/src/webflow-snapshot-repository.ts',
    operation: 'releaseInterrupted', name: 'releaseInterruptedPredicate',
    table: 'webflowSnapshotRuns', columns: leaseColumns, ensures: leaseGuard,
    args: { 'claim.run.id': ['requested', 'string'], 'claim.owner': ['owner', 'string'] },
  }),
  writeRule({
    owner: 'SentimentRepository', file: sentimentFile, operation: 'markReconciled', name: 'advanceSentimentCursor',
    table: 'sentimentSettings', columns: ['projectId', 'enablementEpoch', 'reconciledSequence'],
    args: { projectId: ['project', 'string'], enablementEpoch: ['epoch', 'number'], sequence: ['next', 'number'] },
    assignment: ['reconciledSequence', 'sequence'],
    ensures: ['!outcome === (project !== projectId || epoch !== enablementEpoch || next <= reconciledSequence)'],
  }),
  writeRule({
    file: 'packages/db/src/refresh-receipts.ts', operation: 'carryScheduledRefreshes', name: 'transferRefreshPredicate',
    table: 'scheduledRefreshes', columns: ['scheduleId', 'scheduleVersion', 'finishedAt'],
    args: { scheduleId: ['timer', 'string'], fromVersion: ['prior', 'string'] },
    assignment: ['scheduleVersion', 'toVersion'],
    ensures: ['!outcome === (timer !== scheduleId || prior !== scheduleVersion || finishedAt !== null)'],
  }),
]

const valid = counters.map(key => key + ' >= 0').join(' && ')
const sum = '(' + counters.join(' + ') + ')'
const active = valid + ' && state !== "canceled"'
const terminal = active + ' && runningItems === 0 && pendingItems === 0'

// "replaced" is the existence of a non-cancelled retry of this row. Check
// the complete correlated query before treating that fact as a boolean.
function sqlTaskSelection() {
  assert.ok(seoTasks.id.notNull && seoTasks.status.notNull && !seoTasks.retryOf.notNull)
  const { sql, params } = query(currentSeoTaskCondition())
  const match = /^\("seo_tasks"\."retry_of" IS (NOT )?NULL OR "seo_tasks"\."status" (<>|=) \?\) AND (NOT )?EXISTS \(SELECT 1 FROM seo_tasks AS retry WHERE retry\.retry_of = "seo_tasks"\."id" AND retry\.status <> \?\)$/.exec(sql)
  assert.ok(match, 'Unsupported SQL retry selection')
  assert.equal(params.length, 2)
  assert.equal(params[1], 'cancelled')
  assert.match(params[0], /^[a-z-]+$/)
  const retry = match[1] ? 'retry' : '!retry'
  const comparison = match[2] === '<>' ? ' !== ' : ' === '
  const exists = match[3] ? '!replaced' : 'replaced'
  return [
    'function countsSqlSeoTask(status: string, retry: boolean, replaced: boolean): boolean {',
    '  return (' + retry + ' || status' + comparison + JSON.stringify(params[0]) + ') && ' + exists,
    '}',
  ].join('\n')
}

// The contract uses disjoint populations. It does not compare a bucket to the
// total being derived, so a missing addend or a changed precedence is visible.
export const databaseSqlRules = [...writes, {
  file: sentimentFile,
  name: 'sentimentJobState',
  parameters: ['state', ...counters],
  derive,
  ensures: [
    'state === "canceled" ? outcome === "canceled" : true',
    active + ' ? (outcome === "running") === (runningItems > 0) : true',
    active + ' ? (outcome === "pending") === (runningItems === 0 && pendingItems > 0) : true',
    terminal + ' ? (outcome === "complete") === (failedItems === 0 && canceledItems === 0) : true',
    terminal + ' ? (outcome === "failed") === (failedItems > 0 && completedItems === 0 && canceledItems === 0) : true',
    terminal + ' ? (outcome === "canceled") === (canceledItems > 0 && completedItems === 0 && failedItems === 0) : true',
    terminal + ' ? (outcome === "partial") === ((completedItems > 0 && failedItems + canceledItems > 0) || (failedItems > 0 && canceledItems > 0)) : true',
    // SQL never stores a count below zero. For one anyway, the documented precedence decides.
    '!(' + valid + ') && state !== "canceled" ==> outcome === (completedItems === ' + sum + ' ? "complete" : runningItems > 0 ? "running" : pendingItems > 0 ? "pending" : canceledItems === ' + sum + ' ? "canceled" : failedItems === ' + sum + ' ? "failed" : "partial")',
  ],
}, {
  file: 'packages/db/src/seo-repository.ts',
  name: 'countsSqlSeoTask',
  parameters: ['status', 'retry', 'replaced'],
  derive: sqlTaskSelection,
  ensures: ['!outcome === (replaced || (retry && status === "cancelled"))'],
}]
