// Compile the two snapshot loops into a baseline fold and a per-row emit
// step. JSON keys are typed tuples. Assume ordinary JSON stringification
// on arrays of strings/null and standard Map, Set and Array operations.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { binary, call, declaration, method, name } from './syntax.mjs'

const path = 'packages/intelligence/src/'
const keys = ['queryLocationKey', 'snapshotKey', 'queryProviderKey']
const outputs = {
  detectGains: 'gains', detectRegressions: 'regressions',
  detectFirstCitations: 'firstCitations', detectProviderPickups: 'providerPickups',
}
const fields = {
  gains: ['query', 'provider', 'citationUrl', 'snippet', 'runId'],
  regressions: ['query', 'provider', 'previousCitationUrl', 'previousRunId', 'currentRunId'],
  firstCitations: ['query', 'provider', 'citationUrl', 'runId'],
}
fields.providerPickups = fields.firstCitations
export const transitionRules = [
  ...keys.map(name => ({ file: path + 'snapshot-key.ts', name })),
  ...['detectCitationChanges', ...Object.keys(outputs)].map(name => ({ file: path + 'citation-changes.ts', name })),
]

function body(tree, fnName, parameters) {
  const matches = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === fnName)
  assert.equal(matches.length, 1, fnName)
  const [fn] = matches
  assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
  assert.deepEqual(fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken && !p.questionToken)
    return name(p.name)
  }), parameters)
  return [...fn.body.statements]
}

function member(node) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  return name(node.name)
}

function ref(node) {
  if (ts.isIdentifier(node)) return name(node)
  const field = member(node)
  return ref(node.expression) + '.' + field
}

function project(tree, fn) {
  const statements = body(tree, fn, ['snap'])
  assert.equal(statements.length, 1)
  assert.ok(ts.isReturnStatement(statements[0]))
  const [arr] = method(statements[0].expression, 'JSON', 'stringify', 1)
  assert.ok(ts.isArrayLiteralExpression(arr))
  const parts = arr.elements.map(item => {
    if (ts.isBinaryExpression(item)) {
      assert.equal(item.operatorToken.kind, ts.SyntaxKind.QuestionQuestionToken)
      assert.equal(item.right.kind, ts.SyntaxKind.NullKeyword)
      assert.equal(ref(item.left), 'snap.location')
      return 'ObservedLocation(snap.location)'
    }
    const value = ref(item)
    assert.ok(['snap.query', 'snap.provider'].includes(value))
    return 'Some(' + value + ')'
  })
  return `function ${fn}(snap: AnswerRow): AnswerKey { [${parts.join(', ')}] }\n`
}

function init(statement, id, type) {
  const [local, value] = declaration(statement)
  assert.equal(local, id)
  if (!type) return value
  assert.ok(ts.isNewExpression(value) && value.arguments?.length === 0 && name(value.expression) === type)
}

function entries(node) {
  assert.ok(ts.isObjectLiteralExpression(node))
  const props = new Map()
  for (const p of node.properties) {
    assert.ok(ts.isPropertyAssignment(p))
    const key = name(p.name)
    assert.ok(!props.has(key))
    props.set(key, p.initializer)
  }
  return props
}

function loop(node, source, keyed = true) {
  assert.ok(ts.isForOfStatement(node) && !node.awaitModifier && ts.isBlock(node.statement))
  assert.equal(ref(node.expression), source + '.snapshots')
  const binding = node.initializer
  assert.ok(ts.isVariableDeclarationList(binding) && (binding.flags & ts.NodeFlags.Const))
  assert.equal(binding.declarations.length, 1)
  assert.equal(name(binding.declarations[0].name), 'snap')
  if (!keyed) return [...node.statement.statements]
  const [first, ...rest] = node.statement.statements
  assert.equal(expr(init(first, 'key')), 'snapshotKey(snap)')
  return rest
}

function expr(node) {
  if (ts.isParenthesizedExpression(node)) return expr(node.expression)
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
    return `SourceSweep(${expr(node.left)}, ${expr(node.right)})`
  }
  if (ts.isBinaryExpression(node)) return binary(node, expr)
  if (ts.isPrefixUnaryExpression(node)) {
    assert.equal(node.operator, ts.SyntaxKind.ExclamationToken)
    return '(!' + expr(node.operand) + ')'
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return 'Some(true)'
  if (node.kind === ts.SyntaxKind.FalseKeyword) return 'Some(false)'
  if (ts.isCallExpression(node)) {
    const fn = ref(node.expression)
    if (keys.includes(fn)) {
      const [row] = call(node, fn, 1)
      assert.equal(name(row), 'snap')
      return fn + '(snap)'
    }
    if (fn.endsWith('.has')) {
      const set = name(node.expression.expression)
      assert.ok(['seen', 'changed', 'citedQueries', 'citedPairs', 'stillCited'].includes(set))
      const owner = set.startsWith('cited') ? 'base.' + set : set
      return '(' + expr(method(node, set, 'has', 1)[0]) + ' in ' + owner + ')'
    }
    if (fn === 'sameRunLocation' || fn === 'citationDecision') {
      return fn + '(' + call(node, fn, fn === 'sameRunLocation' ? 2 : 6).map(expr).join(', ') + ')'
    }
    const map = name(node.expression.expression)
    assert.ok(['queries', 'pairs', 'urls', 'sweeps'].includes(map))
    const [key] = method(node, map, 'get', 1)
    return (map === 'urls' || map === 'sweeps' ? 'PreviousValue' : 'EvidenceAt') + '(base.' + map + ', ' + expr(key) + ')'
  }
  const v = ref(node)
  assert.ok(['key', 'pair', 'snap.runId', 'snap.query', 'snap.provider', 'snap.cited', 'snap.citationUrl', 'snap.snippet',
    'currentRun.runId', 'previousRun.runId', 'currentRun.location', 'previousRun.location',
    'change.first', 'change.pickup', 'change.gain', 'change.loss'].includes(v), v)
  return v
}

function guard(statement) {
  assert.ok(ts.isIfStatement(statement) && !statement.elseStatement)
  return expr(statement.expression)
}

function action(statement) {
  let node = statement.thenStatement
  if (ts.isBlock(node)) {
    assert.equal(node.statements.length, 1)
    node = node.statements[0]
  }
  assert.ok(ts.isExpressionStatement(node))
  return node.expression
}

function baseline(node) {
  const steps = loop(node, 'previousRun')
  assert.equal(steps.length, 3)
  const coverage = steps.slice(0, 2).map((s, i) => {
    assert.ok(ts.isExpressionStatement(s))
    const [target, key, observation] = call(s.expression, 'recordCoverage', 3)
    assert.equal(name(target), ['queries', 'pairs'][i])
    return `RecordCoverage(base.${name(target)}, ${expr(key)}, ${expr(observation)})`
  })
  const when = guard(steps[2])
  const writes = steps[2].thenStatement.statements
  assert.equal(writes.length, 4)
  assert.ok(writes.every(ts.isExpressionStatement))
  const [key, url] = method(writes[0].expression, 'urls', 'set', 2)
  const [sweepKey, sweep] = method(writes[1].expression, 'sweeps', 'set', 2)
  const [q] = method(writes[2].expression, 'citedQueries', 'add', 1)
  const [pair] = method(writes[3].expression, 'citedPairs', 'add', 1)
  return `
function AddBaseline(base: Baseline, snap: AnswerRow): Baseline {
  var key := snapshotKey(snap);
  Baseline(${coverage.join(',\n    ')},
    if ${when} then base.urls[${expr(key)} := ${expr(url)}] else base.urls,
    if ${when} then base.sweeps[${expr(sweepKey)} := ${expr(sweep)}] else base.sweeps,
    if ${when} then base.citedQueries + {${expr(q)}} else base.citedQueries,
    if ${when} then base.citedPairs + {${expr(pair)}} else base.citedPairs)
}
`
}

function emit(statement, output, citation) {
  const when = guard(statement)
  let push
  if (citation) push = action(statement)
  else {
    const block = statement.thenStatement
    assert.ok(ts.isBlock(block) && block.statements.length === 2 && block.statements.every(ts.isExpressionStatement))
    assert.equal(name(method(block.statements[0].expression, 'changed', 'add', 1)[0]), 'pair')
    push = block.statements[1].expression
  }
  assert.ok(ts.isCallExpression(push) && !push.questionDotToken && push.arguments.length === 1)
  assert.equal(ref(push.expression), 'result.' + output + '.push')
  const [record] = push.arguments
  if (citation) assert.equal(name(record), 'citation')
  const data = entries(citation ?? record)
  assert.deepEqual(new Set(data.keys()), new Set(fields[output]))
  const constructor = { gains: 'GainRow', regressions: 'LossRow', firstCitations: 'StartedRow', providerPickups: 'StartedRow' }[output]
  const args = fields[output].map(field => expr(data.get(field)))
  return `if ${citation ? 'started && ' : ''}${when} then Some(${constructor}(${args.join(', ')})) else None`
}

function scanner(node, early, collect) {
  const current = loop(collect, 'currentRun', false)
  assert.equal(current.length, 1)
  const filter = guard(current[0])
  const [project] = method(action(current[0]), 'stillCited', 'add', 1)
  const steps = loop(node, 'currentRun')
  assert.equal(steps.length, 9)
  const [pair, decision, loss, gain, skip, add, binding, first, pickup] = steps
  const identity = expr(init(pair, 'pair'))
  const change = expr(init(decision, 'change'))
  const skipWhen = guard(skip)
  assert.ok(ts.isContinueStatement(skip.thenStatement) && !skip.thenStatement.label)
  assert.ok(ts.isExpressionStatement(add))
  const [key] = method(add.expression, 'seen', 'add', 1)
  const citation = init(binding, 'citation')
  return `
ghost function CurrentPairs(rows: seq<AnswerRow>): set<AnswerKey> {
  set snap | snap in rows && ${filter} :: ${expr(project)}
}
ghost function Decide(base: Baseline, currentRun: SweepId, previousRun: SweepId,
    rows: seq<AnswerRow>, seen: set<AnswerKey>, changed: set<AnswerKey>, snap: AnswerRow): Events {
  if ${early} then Events(seen, changed, None, None, None, None) else
  var key := snapshotKey(snap);
  var pair := ${identity};
  var stillCited := CurrentPairs(rows);
  var change := ${change};
  var loss := ${emit(loss, 'regressions')};
  var changed := if loss.Some? then changed + {pair} else changed;
  var gain := ${emit(gain, 'gains')};
  var started := !${skipWhen};
  Events(if started then seen + {${expr(key)}} else seen,
    if gain.Some? then changed + {pair} else changed, loss, gain,
    ${emit(first, 'firstCitations', citation)},
    ${emit(pickup, 'providerPickups', citation)})
}
`
}

function returnsResult(s) {
  assert.ok(ts.isReturnStatement(s))
  assert.equal(name(s.expression), 'result')
}

function detectors(tree) {
  const deps = new Map([
    ['recordCoverage', './query-coverage.js'], ['queryLocationKey', './snapshot-key.js'],
    ['snapshotKey', './snapshot-key.js'], ['queryProviderKey', './snapshot-key.js'], ['sameRunLocation', './snapshot-key.js'],
  ])
  for (const imp of tree.statements.filter(ts.isImportDeclaration)) {
    const clause = imp.importClause
    if (clause?.isTypeOnly) continue
    assert.ok(clause && !clause.name && ts.isNamedImports(clause.namedBindings))
    for (const m of clause.namedBindings.elements) {
      assert.ok(!m.propertyName && !m.isTypeOnly && deps.get(name(m.name)) === imp.moduleSpecifier.text)
      deps.delete(name(m.name))
    }
  }
  assert.equal(deps.size, 0)
  const runs = ['currentRun', 'previousRun']
  for (const [fn, field] of Object.entries(outputs)) {
    const statements = body(tree, fn, runs)
    assert.ok(statements.length === 1 && ts.isReturnStatement(statements[0]))
    const value = statements[0].expression
    assert.equal(member(value), field)
    assert.deepEqual(call(value.expression, 'detectCitationChanges', 2).map(name), runs)
  }
  const statements = body(tree, 'detectCitationChanges', runs)
  assert.equal(statements.length, 15)
  const [start, check, queries, pairs, urls, sweeps, hitQueries, hitPairs, prior, hits, collect, changed, seen, scan, end] = statements
  const initial = entries(init(start, 'result'))
  assert.deepEqual(new Set(initial.keys()), new Set(Object.values(outputs)))
  for (const array of initial.values()) assert.ok(ts.isArrayLiteralExpression(array) && !array.elements.length)
  const early = guard(check)
  returnsResult(check.thenStatement)
  init(queries, 'queries', 'Map')
  init(pairs, 'pairs', 'Map')
  init(urls, 'urls', 'Map')
  init(sweeps, 'sweeps', 'Map')
  init(hitQueries, 'citedQueries', 'Set')
  init(hitPairs, 'citedPairs', 'Set')
  init(hits, 'stillCited', 'Set')
  init(changed, 'changed', 'Set')
  init(seen, 'seen', 'Set')
  returnsResult(end)
  return baseline(prior) + scanner(scan, early, collect)
}

export function transitionProof() {
  let program = '\n'
  for (const { tree, rule } of proofSources([transitionRules[0], transitionRules[keys.length]])) {
    // Reject shadowed built-ins and additional top-level effects.
    for (const s of tree.statements) {
      assert.ok(ts.isImportDeclaration(s) || ts.isFunctionDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s))
      if (ts.isFunctionDeclaration(s)) assert.ok(!['Map', 'Set', 'JSON'].includes(name(s.name)))
      if (rule.name === keys[0] && ts.isImportDeclaration(s)) assert.ok(s.importClause?.isTypeOnly)
    }
    program += rule.name === keys[0] ? keys.map(key => project(tree, key)).join('') : detectors(tree)
  }
  return program + readFileSync(new URL('./transitions.dfy', import.meta.url), 'utf8')
}
