// The GET /timeline callback advances a local Map during Array.map. Lower its
// reads, writes and returned fields in order. Grouping and sorting happen
// before this boundary, so the induction accepts any order of resolved rows.
import { parseSignature } from './translate.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { isCitationStateMeasured as direct } from '../../packages/contracts/src/citation-measurement.ts'
import { isCitationStateMeasured as published } from '../../packages/contracts/src/index.ts'
import { CitationStates } from '../../packages/contracts/src/run.ts'

const file = 'packages/api-routes/src/history.ts'
export const locationHistoryRules = [{
  file, ...parseSignature('citationTransition(lastMeasured, state)'),
  strings: ['CitationState'],
  ensures: [
    '(outcome === "not-measured") === (state === "not-measured")',
    '(outcome === "new") === (state !== "not-measured" && lastMeasured === null)',
    '(outcome === "emerging") === (state === "cited" && lastMeasured === "not-cited")',
    '(outcome === "lost") === (state === "not-cited" && lastMeasured === "cited")',
    // Any other measured pair repeats the current state; only "cited" reads as cited.
    '(state !== "not-measured" && lastMeasured !== null && !(state === "cited" && lastMeasured === "not-cited") && !(state === "not-cited" && lastMeasured === "cited")) ==> outcome === (state === "cited" ? "cited" : "not-cited")',
  ],
}]

function name(node) {
  assert.ok(ts.isIdentifier(node))
  return node.text
}

function literal(node) {
  assert.ok(ts.isStringLiteral(node))
  assert.match(node.text, /^[a-z-]+$/)
  return JSON.stringify(node.text)
}

function parameters(fn, arity) {
  assert.ok(!fn.asteriskToken && !fn.modifiers?.length && ts.isBlock(fn.body))
  assert.equal(fn.parameters.length, arity)
  return fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken && !p.questionToken)
    return name(p.name)
  })
}

function declaration(node, flag = ts.NodeFlags.Const) {
  assert.ok(ts.isVariableStatement(node) && (node.declarationList.flags & flag))
  assert.equal(node.declarationList.declarations.length, 1)
  const [d] = node.declarationList.declarations
  return [name(d.name), d.initializer]
}

function member(node, owner) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  assert.equal(name(node.expression), owner)
  return name(node.name)
}

function args(node, owner, fn, arity) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken)
  assert.equal(owner ? member(node.expression, owner) : name(node.expression), fn)
  assert.equal(node.arguments.length, arity)
  return [...node.arguments]
}

function record(node, keys, expression) {
  assert.ok(ts.isObjectLiteralExpression(node))
  const fields = new Map(node.properties.map(p => {
    assert.ok(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer)
    return [name(p.name), p.initializer ?? p.name]
  }))
  assert.equal(fields.size, node.properties.length)
  assert.deepEqual([...fields.keys()].sort(), [...keys].sort())
  return keys.map(key => expression(fields.get(key), key)).join(', ')
}

// Trace each scope literal to its destination. Reject another call, aliases,
// or a shadowed helper rather than proving a detached copy of the callback.
function route(tree) {
  const scopes = new Map()
  let fn
  let helper
  let placeOf
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'computeTransitions') {
      assert.ok(!fn)
      fn = node
    }
    if (ts.isIdentifier(node) && node.text === 'computeTransitions' && node.parent !== fn) {
      const call = node.parent
      const [rows, scope] = args(call, null, node.text, 2)
      const target = call.parent
      let series
      if (ts.isVariableDeclaration(target)) {
        assert.equal(name(rows), 'qSnapshots')
        series = name(target.name)
      } else {
        assert.ok(ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken)
        assert.ok(target.right === call && ts.isElementAccessExpression(target.left))
        series = name(target.left.expression)
        const [input] = args(rows, null, 'oneAnswerPerRunAndLocation', 1)
        assert.equal(name(input), series === 'providerRuns' ? 'provSnaps' : 'modelSnaps')
      }
      assert.ok(!scopes.has(series))
      scopes.set(series, literal(scope))
    }
    if (ts.isIdentifier(node) && node.text === 'placeOf' && node.parent.name !== node) args(node.parent, null, node.text, 1)
    if (node.name && ts.isIdentifier(node.name) && (ts.isImportSpecifier(node) || ts.isNamespaceImport(node)
      || ts.isImportClause(node) || ts.isVariableDeclaration(node) || ts.isParameterDeclaration(node)
      || ts.isBindingElement(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node))) {
      const id = node.name.text
      assert.notEqual(id, 'Map')
      if (id === 'citationTransition') assert.ok(ts.isFunctionDeclaration(node) && node.parent === tree)
      if (id === 'placeOf') {
        assert.ok(!placeOf && ts.isFunctionDeclaration(node))
        placeOf = node
      }
      if (id === 'isCitationStateMeasured') {
        assert.ok(ts.isImportSpecifier(node) && !node.propertyName && !node.isTypeOnly && !node.parent.parent.isTypeOnly)
        assert.equal(node.parent.parent.parent.moduleSpecifier.text, '@canonry/canonry-contracts')
        helper = node
      }
    }
    node.forEachChild(visit)
  }
  visit(tree)
  assert.ok(fn && helper && placeOf?.parent === fn.parent)
  const handler = fn.parent.parent
  assert.ok(ts.isArrowFunction(handler) && ts.isCallExpression(handler.parent))
  const [path, callback] = args(handler.parent, 'app', 'get', 2)
  assert.ok(ts.isStringLiteral(path) && path.text === '/projects/:name/timeline' && callback === handler)
  assert.deepEqual([...scopes.keys()].sort(), ['modelRuns', 'providerRuns', 'runEntries'])
  return { fn, scopes, place: lowerPlace(placeOf) }
}

// The answer's own location, else its run's. sweep-order.mjs binds
// runLocationById to the selected runs.
function lowerPlace(fn) {
  const [row] = parameters(fn, 1)
  assert.equal(fn.body.statements.length, 1)
  const [output] = fn.body.statements
  assert.ok(ts.isReturnStatement(output))
  function either(node) {
    assert.ok(ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    return [node.left, node.right]
  }
  const [known, none] = either(output.expression)
  assert.equal(none.kind, ts.SyntaxKind.NullKeyword)
  const [own, lookup] = either(known)
  const [run] = args(lookup, 'runLocationById', 'get', 1)
  const [location, runId] = [own, run].map(node => 'row.' + member(node, row))
  return `(if ${location}.Some? then ${location} else if ${runId} in places then places[${runId}] else None)`
}

function sweep({ fn, scopes, place }) {
  const [rows, scope] = parameters(fn, 2)
  assert.equal(fn.body.statements.length, 2)
  const [init, result] = fn.body.statements
  const [map, empty] = declaration(init)
  assert.ok(ts.isNewExpression(empty) && name(empty.expression) === 'Map' && empty.arguments?.length === 0)
  assert.ok(ts.isReturnStatement(result))
  const [callback] = args(result.expression, rows, 'map', 1)
  assert.ok(ts.isArrowFunction(callback))
  const [row] = parameters(callback, 1)
  assert.equal(callback.body.statements.length, 10)
  const [time, group, read, last, transition, write, visibility, mention, branch, output] = callback.body.statements
  const [stamp, clock] = declaration(time)
  const [key, groupBy] = declaration(group)
  const [prev, lookup] = declaration(read)
  const [baseline, coalesce] = declaration(last)
  const [change, compute] = declaration(transition)
  const [legacy, initialLegacy] = declaration(visibility, ts.NodeFlags.Let)
  const [canonical, initialMention] = declaration(mention, ts.NodeFlags.Let)
  const locals = [rows, scope, map, row, stamp, key, prev, baseline, change, legacy, canonical, 'runCreatedAtById', 'runLocationById', 'placeOf']
  assert.equal(new Set(locals).size, locals.length)

  const values = new Map([[scope, 'scope']])
  function expr(node, optional = false) {
    if (ts.isIdentifier(node)) {
      assert.ok(values.has(node.text), node.text)
      return values.get(node.text)
    }
    if (ts.isStringLiteral(node)) return literal(node)
    if (node.kind === ts.SyntaxKind.NullKeyword) return 'None'
    if (ts.isConditionalExpression(node)) {
      return '(if ' + expr(node.condition) + ' then ' + expr(node.whenTrue, optional) + ' else ' + expr(node.whenFalse, optional) + ')'
    }
    if (ts.isPropertyAccessExpression(node)) {
      if (name(node.expression) === prev) {
        return 'prior.value.' + member(node, prev)
      }
      const field = member(node, row)
      assert.ok(['runId', 'location', 'createdAt', 'answerMentioned', 'citationState'].includes(field))
      return optional && field !== 'location' ? 'Some(row.' + field + ')' : 'row.' + field
    }
    if (ts.isCallExpression(node)) {
      const arity = { isCitationStateMeasured: 1, citationTransition: 2 }
      const callee = name(node.expression)
      if (callee === 'placeOf') {
        assert.equal(name(args(node, null, callee, 1)[0]), row)
        return place
      }
      assert.ok(Object.hasOwn(arity, callee))
      return callee + '(' + args(node, null, callee, arity[callee]).map(arg => expr(arg)).join(', ') + ')'
    }
    if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
        // Map.get returns undefined. Convert to None only where the caller
        // explicitly coalesces the optional access to null.
        if (ts.isPropertyAccessExpression(node.left)) {
          assert.ok(node.left.questionDotToken && name(node.left.expression) === prev)
          assert.equal(name(node.left.name), 'lastMeasured')
          assert.equal(node.right.kind, ts.SyntaxKind.NullKeyword)
          return '(if prior.Some? then prior.value.lastMeasured else None)'
        }
        assert.equal(name(node.left), stamp)
        return '(if stamp.Some? then stamp.value else ' + expr(node.right) + ')'
      }
      const op = { '===': '==', '!==': '!=' }[node.operatorToken.getText()]
      assert.ok(op)
      return '(' + expr(node.left) + ' ' + op + ' ' + expr(node.right) + ')'
    }
    assert.ok(ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
    assert.equal(name(node.operand), prev)
    return 'prior.None?'
  }

  const [run] = args(clock, 'runCreatedAtById', 'get', 1)
  const runId = expr(run)
  const partition = expr(groupBy)
  values.set(key, 'key')
  const [readKey] = args(lookup, map, 'get', 1)
  const index = expr(readKey)
  const measured = expr(coalesce)
  values.set(baseline, 'baseline')
  const delta = expr(compute)
  values.set(change, 'delta')
  assert.ok(ts.isExpressionStatement(write))
  const [writeKey, value] = args(write.expression, map, 'set', 2)
  const destination = expr(writeKey)
  const stored = record(value, ['answerMentioned', 'lastMeasured'], (node, field) => expr(node, field === 'lastMeasured'))

  // Merge both mutable transition labels after evaluating assignments in
  // order within each branch. A legacy assignment may use the new label.
  values.set(legacy, expr(initialLegacy))
  values.set(canonical, expr(initialMention))
  function apply(block) {
    if (ts.isBlock(block)) {
      for (const statement of block.statements) {
        assert.ok(ts.isExpressionStatement(statement))
        const assignment = statement.expression
        assert.ok(ts.isBinaryExpression(assignment) && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken)
        const target = name(assignment.left)
        assert.ok(target === legacy || target === canonical)
        values.set(target, expr(assignment.right))
      }
      return
    }
    assert.ok(ts.isIfStatement(block))
    const guard = expr(block.expression)
    const before = new Map(values)
    apply(block.thenStatement)
    const yes = new Map(values)
    for (const id of [legacy, canonical]) values.set(id, before.get(id))
    if (block.elseStatement) apply(block.elseStatement)
    for (const id of [legacy, canonical]) values.set(id, '(if ' + guard + ' then ' + yes.get(id) + ' else ' + values.get(id) + ')')
  }
  apply(branch)
  assert.ok(ts.isReturnStatement(output))
  const point = record(output.expression, [
    'runId', 'createdAt', 'citationState', 'transition', 'answerMentioned', 'visibilityState',
    'visibilityTransition', 'mentionState', 'mentionTransition', 'location',
  ], node => expr(node))
  return `
function ComputeTransitions(xs: seq<TimelineAnswer>, times: map<string, string>, places: map<string, Option<string>>, series: TimelineSeries): TimelineHistory
  decreases |xs|
{
  if |xs| == 0 then TimelineHistory(map[], []) else
  var history := ComputeTransitions(xs[..|xs|-1], times, places, series);
  var row := xs[|xs|-1];
  var scope := if series == QuerySeries then ${scopes.get('runEntries')}
               else if series == ProviderSeries then ${scopes.get('providerRuns')} else ${scopes.get('modelRuns')};
  var stamp := if ${runId} in times then Some(times[${runId}]) else None;
  var key := ${partition};
  var prior := if ${index} in history.slots then Some(history.slots[${index}]) else None;
  var baseline := ${measured};
  var delta := ${delta};
  var slots := history.slots[${destination} := TimelineBaseline(${stored})];
  TimelineHistory(slots, history.points + [TimelinePoint(${point})])
}
`
}

export function locationHistoryProof() {
  assert.equal(published, direct)
  assert.deepEqual(Object.values(CitationStates).sort(), ['cited', 'not-cited', 'not-measured'])
  for (const { tree } of proofSources(locationHistoryRules)) {
    return sweep(route(tree)) + readFileSync(new URL('./location-history.dfy', import.meta.url), 'utf8')
  }
  throw new Error('Missing timeline transition rule')
}
