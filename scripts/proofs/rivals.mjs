// Lower Map writes per domain and Set writes to their finite images. The
// map comprehension must prove that repeated writes agree on their value.
// Iteration order stays a runtime check. Key projections are pure and total.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { binary, call, declaration, method, name } from './syntax.mjs'

const base = 'packages/intelligence/src/'
const parameters = {
  observedKeys: ['run', 'keyOf'],
  buildCompetitorQueryMap: ['run', 'tracked'],
  detectCompetitorGains: ['currentRun', 'previousRun', 'opts'],
  detectCompetitorLosses: ['currentRun', 'previousRun', 'opts'],
}
export const rivalRules = Object.keys(parameters).map(name => ({
  file: base + (name === 'observedKeys' ? 'observation-coverage.ts' : 'competitor-changes.ts'), name,
}))
export const rivalLemmas = ['RivalProjections', 'RivalCoverage', 'RivalMembership', 'RivalOrigins', 'RivalEligibility', 'RivalUnique', 'RivalMovements']

function ref(node) {
  if (ts.isIdentifier(node)) return name(node)
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  return ref(node.expression) + '.' + name(node.name)
}

function local(stmt, id) {
  const [variable, value] = declaration(stmt)
  assert.equal(variable, id)
  return value
}

function construct(node, type, args = []) {
  assert.ok(ts.isNewExpression(node) && name(node.expression) === type)
  assert.deepEqual(node.arguments?.map(ref), args)
}

function loop(stmt, iterator, binding, length) {
  assert.ok(ts.isForOfStatement(stmt) && !stmt.awaitModifier && ts.isBlock(stmt.statement))
  assert.equal(ref(stmt.expression), iterator)
  const vars = stmt.initializer
  assert.ok(ts.isVariableDeclarationList(vars) && (vars.flags & ts.NodeFlags.Const))
  assert.equal(vars.declarations.length, 1)
  const [d] = vars.declarations
  assert.ok(!d.initializer)
  if (Array.isArray(binding)) {
    assert.ok(ts.isArrayBindingPattern(d.name))
    assert.deepEqual(d.name.elements.map(e => {
      assert.ok(ts.isBindingElement(e) && !e.propertyName && !e.dotDotDotToken && !e.initializer)
      return name(e.name)
    }), binding)
  } else assert.equal(name(d.name), binding)
  assert.equal(stmt.statement.statements.length, length)
  return stmt.statement.statements
}

function condition(node) {
  if (ts.isParenthesizedExpression(node)) return condition(node.expression)
  if (ts.isPrefixUnaryExpression(node)) {
    assert.equal(node.operator, ts.SyntaxKind.ExclamationToken)
    return '(!' + condition(node.operand) + ')'
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken) return binary(node, condition)
    assert.ok(op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken)
    const left = ref(node.left)
    if (left === 'snap.cited') {
      assert.equal(node.right.kind, ts.SyntaxKind.NullKeyword)
      return op === ts.SyntaxKind.EqualsEqualsEqualsToken ? 'snap.answer.cited.None?' : 'snap.answer.cited.Some?'
    }
    assert.ok(ts.isNumericLiteral(node.right) && node.right.text === '0')
    assert.ok(['snap.citedCompetitorDomains.length', 'tracked.size'].includes(left))
    return '(' + (left === 'tracked.size' ? 'tracked' : 'snap.domains.value') +
      (op === ts.SyntaxKind.EqualsEqualsEqualsToken ? ' == {}' : ' != {}') + ')'
  }
  if (ts.isCallExpression(node)) {
    if (ts.isIdentifier(node.expression)) {
      const locations = call(node, 'sameRunLocation', 2).map(ref)
      for (const loc of locations) assert.ok(['currentRun.location', 'previousRun.location'].includes(loc))
      return 'sameRunLocation(' + locations.join(', ') + ')'
    }
    const owner = name(node.expression.expression)
    assert.ok(['tracked', 'previousObservedQueries', 'known'].includes(owner))
    const [item] = method(node, owner, 'has', 1)
    assert.equal(name(item), { tracked: 'domain', previousObservedQueries: 'key', known: 'query' }[owner])
    return '(' + name(item) + ' in ' + owner + ')'
  }
  const field = ref(node)
  if (field === 'currentQs') return '(currentQs != map[])'
  assert.ok(['snap.query', 'snap.citedCompetitorDomains'].includes(field))
  return field === 'snap.query' ? '(snap.answer.query != "")' : 'snap.domains.Some?'
}

function branch(stmt, predicate) {
  assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement && predicate(stmt.thenStatement))
  return condition(stmt.expression)
}

function skip(stmt) {
  return branch(stmt, s => ts.isContinueStatement(s) && !s.label)
}

function invoke(stmt, owner, methodName, arity) {
  assert.ok(ts.isExpressionStatement(stmt))
  return method(stmt.expression, owner, methodName, arity)
}

function readMap(stmt, id, key) {
  const read = local(stmt, id)
  assert.ok(ts.isBinaryExpression(read) && read.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  construct(read.right, 'Map')
  const map = name(read.left.expression.expression)
  assert.equal(name(method(read.left, map, 'get', 1)[0]), key)
  return map
}

function observation([init, scan, end]) {
  construct(local(init, 'observed'), 'Set')
  assert.ok(ts.isReturnStatement(end) && name(end.expression) === 'observed')
  const [add] = loop(scan, 'run.snapshots', 'snap', 1)
  const when = branch(add, ts.isExpressionStatement)
  const [project] = invoke(add.thenStatement, 'observed', 'add', 1)
  assert.equal(name(call(project, 'keyOf', 1)[0]), 'snap')
  return `
ghost function RivalObserved<K>(run: RivalSweep, keyOf: RivalRow -> K): set<K> {
  set snap | snap in run.snapshots && ${when} :: keyOf(snap)
}
`
}

function index([init, scan, end]) {
  construct(local(init, 'result'), 'Map')
  assert.ok(ts.isReturnStatement(end) && name(end.expression) === 'result')
  const [filter, domains] = loop(scan, 'run.snapshots', 'snap', 2)
  const [untracked, existing, put, publish] = loop(domains, 'snap.citedCompetitorDomains', 'domain', 4)
  assert.equal(readMap(existing, 'existing', 'domain'), 'result')
  const [key, label] = invoke(put, 'existing', 'set', 2)
  assert.equal(name(call(key, 'queryLocationKey', 1)[0]), 'snap')
  assert.equal(ref(label), 'snap.query')
  assert.deepEqual(invoke(publish, 'result', 'set', 2).map(name), ['domain', 'existing'])
  return `
ghost function RivalIndex(run: RivalSweep, tracked: set<string>, domain: string): map<AnswerKey, string> {
  map snap | snap in run.snapshots && !${skip(filter)}
    && domain in snap.domains.value && !${skip(untracked)}
    :: queryLocationKey(snap.answer) := snap.answer.query
}
`
}

function source(value) {
  const run = name(value)
  assert.ok(['currentRun', 'previousRun'].includes(run))
  return run
}

function empty(node) {
  assert.ok(ts.isArrayLiteralExpression(node) && !node.elements.length)
}

function gains([track, early, current, previous, observed, init, scan, end]) {
  construct(local(track, 'tracked'), 'Set', ['opts.trackedCompetitors'])
  const stop = branch(early, ts.isReturnStatement)
  empty(early.thenStatement.expression)
  const sources = new Map()
  for (const [stmt, id] of [[current, 'currentMap'], [previous, 'previousMap']]) {
    const [run, tracked] = call(local(stmt, id), 'buildCompetitorQueryMap', 2)
    assert.equal(name(tracked), 'tracked')
    sources.set(id, source(run))
  }
  const [measured, project] = call(local(observed, 'previousObservedQueries'), 'observedKeys', 2)
  assert.equal(name(project), 'queryLocationKey')
  empty(local(init, 'result'))
  const [now, emptyCurrent, seed, pairs] = loop(scan, 'tracked', 'competitorDomain', 4)
  const read = get => {
    const map = name(get.expression.expression)
    assert.equal(name(method(get, map, 'get', 1)[0]), 'competitorDomain')
    const run = sources.get(map)
    assert.ok(run)
    return `RivalIndex(${run}, tracked, competitorDomain)`
  }
  const prior = local(seed, 'known')
  assert.ok(ts.isNewExpression(prior) && name(prior.expression) === 'Set' && prior.arguments?.length === 1)
  const [values] = prior.arguments
  assert.ok(ts.isCallExpression(values) && !values.questionDotToken && !values.arguments.length)
  const access = values.expression
  assert.ok(ts.isPropertyAccessExpression(access) && access.questionDotToken && name(access.name) === 'values')
  const [a, b, remember, write] = loop(pairs, 'currentQs', ['key', 'query'], 4)
  assert.equal(name(invoke(remember, 'known', 'add', 1)[0]), 'query')
  const [output] = invoke(write, 'result', 'push', 1)
  assert.ok(ts.isObjectLiteralExpression(output))
  assert.deepEqual(output.properties.map(p => {
    assert.ok(ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer)
    return name(p.name)
  }).sort(), ['competitorDomain', 'query'])
  assert.ok(ts.isReturnStatement(end) && name(end.expression) === 'result')
  return `
ghost function RivalGain(currentRun: RivalSweep, previousRun: RivalSweep, tracked: set<string>,
                         competitorDomain: string): RivalPlan {
  if ${stop} || competitorDomain !in tracked then RivalPlan({}, map[]) else
  var previousObservedQueries := RivalObserved(${source(measured)}, RivalKey);
  var currentQs := ${read(local(now, 'currentQs'))};
  if ${skip(emptyCurrent)} then RivalPlan({}, map[]) else
  RivalPlan(${read(access.expression)}.Values,
    map key | key in currentQs && !${skip(a)} :: key := currentQs[key])
}

ghost function RivalStep(log: RivalLog, query: string, competitorDomain: string): RivalLog {
  var known := log.known;
  if ${skip(b)} then log else
  RivalLog(known + {query}, log.events + multiset{RivalChange(query, competitorDomain)})
}
`
}

function losses([end]) {
  assert.ok(ts.isReturnStatement(end))
  const [a, b, opts] = call(end.expression, 'detectCompetitorGains', 3)
  assert.equal(name(opts), 'opts')
  return `
ghost function RivalLoss(currentRun: RivalSweep, previousRun: RivalSweep, tracked: set<string>,
                         competitorDomain: string): RivalPlan {
  RivalGain(${source(a)}, ${source(b)}, tracked, competitorDomain)
}
`
}

export function rivalProof() {
  const lower = new Map([
    ['observedKeys', [observation, 3]], ['buildCompetitorQueryMap', [index, 3]],
    ['detectCompetitorGains', [gains, 8]], ['detectCompetitorLosses', [losses, 1]],
  ])
  const bindings = new Map([
    ['queryLocationKey', './snapshot-key.js'], ['sameRunLocation', './snapshot-key.js'],
    ['observedKeys', './observation-coverage.js'],
  ])
  let code = ''
  for (const { tree, rule } of proofSources([rivalRules[0], rivalRules[1]])) {
    for (const s of tree.statements) {
      if (ts.isInterfaceDeclaration(s)) continue
      if (ts.isImportDeclaration(s)) {
        const c = s.importClause
        if (c?.isTypeOnly) continue
        assert.ok(rule.name !== 'observedKeys' && c && !c.name && ts.isNamedImports(c.namedBindings))
        for (const entry of c.namedBindings.elements) {
          assert.ok(!entry.propertyName && !entry.isTypeOnly)
          const id = name(entry.name)
          assert.equal(bindings.get(id), s.moduleSpecifier.text)
          bindings.delete(id)
        }
        continue
      }
      assert.ok(ts.isFunctionDeclaration(s) && !s.asteriskToken && !s.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
      const id = name(s.name)
      assert.ok(lower.has(id) && rivalRules.some(r => r.file === rule.file && r.name === id))
      assert.deepEqual(s.parameters.map(p => {
        assert.ok(!p.dotDotDotToken && !p.initializer && !p.questionToken)
        return name(p.name)
      }), parameters[id])
      const [compile, length] = lower.get(id)
      assert.equal(s.body.statements.length, length)
      code += compile(s.body.statements)
      lower.delete(id)
    }
  }
  assert.equal(bindings.size + lower.size, 0)
  return code + readFileSync(new URL('./rivals.dfy', import.meta.url), 'utf8')
}
