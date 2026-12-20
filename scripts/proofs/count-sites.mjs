// Prove the predicate at each actual Array.filter(...).length. The companion
// induction handles arbitrary dense sequences, including duplicates. Assume
// ordinary arrays, stable records/sets and the named populations at count time.
// Only register the callback, never the surrounding report or its data load.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import * as contracts from '../../packages/contracts/src/index.ts'
import { proofSources } from './sources.mjs'
import { call, method, name } from './syntax.mjs'

function unwrap(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) node = node.expression
  return node
}

function field(node, key) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken && name(node.name) === key, key)
  return node.expression
}

function path(node) {
  if (ts.isIdentifier(node)) return name(node)
  if (ts.isArrayLiteralExpression(node) && node.elements.length === 1 && ts.isSpreadElement(node.elements[0])) {
    return '...' + path(node.elements[0].expression)
  }
  if (ts.isCallExpression(node) && !node.questionDotToken) {
    return path(node.expression) + '(' + node.arguments.map(name).join(',') + ')'
  }
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  return path(node.expression) + '.' + name(node.name)
}

function one(items, key) {
  assert.equal(items.length, 1, key)
  return items[0]
}

function owner(tree, key) {
  const fn = one(tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === key), key)
  assert.ok(fn.body && !fn.asteriskToken)
  return fn
}

function local(block, key) {
  const statement = one(block.statements.filter(s => ts.isVariableStatement(s)
    && s.declarationList.declarations.some(d => d.name.text === key)), key)
  assert.ok(statement.declarationList.flags & ts.NodeFlags.Const)
  return one(statement.declarationList.declarations, key).initializer
}

function returned(block) {
  const stmt = block.statements.at(-1)
  assert.ok(ts.isReturnStatement(stmt))
  return unwrap(stmt.expression)
}

// Follow the actual field through a shorthand or a renamed constant. Reject
// spreads and computed keys that could overwrite the value at publication.
function property(object, key) {
  assert.ok(ts.isObjectLiteralExpression(object))
  const found = one(object.properties.filter(p => {
    assert.ok(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer))
    return name(p.name) === key
  }), key)
  return found.initializer ?? found.name
}

function output(block, key, object = returned(block)) {
  const node = property(object, key)
  return ts.isIdentifier(node) ? local(block, name(node)) : node
}

function arrow(fn) {
  assert.ok(ts.isArrowFunction(fn) && !fn.modifiers && !fn.typeParameters)
  const param = one(fn.parameters, 'unary callback')
  assert.ok(!param.dotDotDotToken && !param.initializer && !param.questionToken)
  return name(param.name)
}

function callback(node, operation, population) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken)
  assert.equal(path(field(node.expression, operation)), population)
  return one(node.arguments, operation)
}

// A model lists the scalar projections a predicate can observe. All other
// fields, captures, constants and operators are rejected. For open strings
// strict equality can distinguish only the accepted literals. Keep '' apart
// for truthiness and an opaque representative for all other nonempty values.
const other = Symbol('other nonempty string')
const flags = [false, true]
const states = Object.values(contracts.CitationStates)

function table(columns, expected) {
  const domains = Object.values(columns)
  // An open string may equal a literal from another column (for instance
  // a legacy citation state equal to the name of a retrieval status).
  const known = domains.flat().filter(value => typeof value === 'string')
  const rows = domains.map(values => values.includes(other) ? [...new Set([...values, ...known])] : values).reduce((rows, values) =>
    rows.flatMap(row => values.map(value => [...row, value])), [[]])
  assert.ok(rows.length)
  return { columns, rows, expected }
}

function flag(key, included = true) {
  return table({ [key]: flags }, value => value === included)
}

function accepts(key, ...values) {
  const domain = new Set([...values, null, undefined, false, true, '', 0, NaN, other])
  return table({ [key]: [...domain] }, value => values.includes(value))
}

// The symbols supplied by the contracts package or module-level constants
// must actually be the ones in scope, including inside anonymous callbacks.
const bindings = new WeakMap()
function declarations(tree) {
  if (bindings.has(tree)) return bindings.get(tree)
  const names = new Map()
  function visit(node) {
    if (node.name && ts.isIdentifier(node.name)
      && (ts.isBindingElement(node) || ts.isVariableDeclaration(node) || ts.isParameterDeclaration(node)
        || ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node)
        || ts.isClassExpression(node) || ts.isEnumDeclaration(node) || ts.isImportSpecifier(node)
        || ts.isImportClause(node) || ts.isNamespaceImport(node) || ts.isImportEqualsDeclaration(node))) {
      const key = name(node.name)
      names.set(key, (names.get(key) ?? 0) + 1)
    }
    node.forEachChild(visit)
  }
  visit(tree)
  bindings.set(tree, names)
  return names
}

function imported(tree, key) {
  assert.equal(declarations(tree).get(key), 1, 'Shadowed import ' + key)
  const imports = tree.statements.filter(s => ts.isImportDeclaration(s)
    && s.moduleSpecifier.text === '@canonry/canonry-contracts' && !s.importClause?.isTypeOnly)
  assert.ok(imports.some(s => s.importClause?.namedBindings?.elements?.some(i =>
    !i.propertyName && !i.isTypeOnly && name(i.name) === key)), key)
  assert.ok(Object.hasOwn(contracts, key))
  return contracts[key]
}

function enumValue(tree, node) {
  assert.ok(!node.questionDotToken)
  const values = imported(tree, name(node.expression))
  if (ts.isElementAccessExpression(node)) assert.ok(ts.isStringLiteral(node.argumentExpression))
  const member = ts.isPropertyAccessExpression(node) ? name(node.name) : node.argumentExpression.text
  assert.ok(Object.hasOwn(values, member) && typeof values[member] === 'string')
  return values[member]
}

function literalList(tree, key, seen = new Set()) {
  assert.equal(declarations(tree).get(key), 1, 'Shadowed list ' + key)
  assert.ok(!seen.has(key))
  seen.add(key)
  const array = unwrap(local(tree, key))
  assert.ok(ts.isArrayLiteralExpression(array))
  return array.elements.flatMap(item => ts.isSpreadElement(item)
    ? literalList(tree, name(item.expression), seen) : [enumValue(tree, item)])
}

function verify(tree, fn, model) {
  const item = arrow(fn)
  const { columns, rows, expected } = model
  const keys = Object.keys(columns)
  const literals = new Set(Object.values(columns).flat())
  const captures = new Set()
  function projection(key) {
    const index = keys.indexOf(key)
    assert.notEqual(index, -1, 'Unmodeled count input ' + key)
    return row => row[index]
  }
  function constant(value) {
    assert.ok(literals.has(value), 'Unmodeled count literal ' + String(value))
    return () => value
  }
  function keyOf(node) {
    if (ts.isIdentifier(node)) {
      if (name(node) === item) return '$'
      assert.notEqual(name(node), '$')
      return name(node)
    }
    if (ts.isCallExpression(node)) {
      assert.ok(!node.questionDotToken)
      return keyOf(node.expression) + '(' + keyOf(one(node.arguments, 'lookup')) + ')'
    }
    assert.ok(ts.isPropertyAccessExpression(node))
    return keyOf(node.expression) + (node.questionDotToken ? '?.' : '.') + name(node.name)
  }
  function lower(node) {
    if (ts.isParenthesizedExpression(node)) return lower(node.expression)
    if (ts.isStringLiteral(node)) return constant(node.text)
    if (node.kind === ts.SyntaxKind.NullKeyword) return constant(null)
    if (node.kind === ts.SyntaxKind.TrueKeyword) return constant(true)
    if (node.kind === ts.SyntaxKind.FalseKeyword) return constant(false)
    if (ts.isNumericLiteral(node) && node.text === '0') return constant(0)
    if (ts.isIdentifier(node)) {
      if (name(node) === item) return projection('$')
      assert.notEqual(name(node), '$')
      captures.add(name(node))
      if (name(node) !== 'undefined') return projection(name(node))
      assert.ok(!declarations(tree).has('undefined'))
      return constant(undefined)
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      const child = lower(node.operand)
      return row => !child(row)
    }
    if (ts.isConditionalExpression(node)) {
      const condition = lower(node.condition)
      const yes = lower(node.whenTrue)
      const no = lower(node.whenFalse)
      return row => condition(row) ? yes(row) : no(row)
    }
    if (ts.isBinaryExpression(node)) {
      if (ts.isTypeOfExpression(node.left)) {
        assert.equal(node.operatorToken.kind, ts.SyntaxKind.EqualsEqualsEqualsToken)
        assert.ok(ts.isStringLiteral(node.right) && node.right.text === 'boolean')
        const value = lower(node.left.expression)
        return row => typeof value(row) === 'boolean'
      }
      const a = lower(node.left)
      const b = lower(node.right)
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.EqualsEqualsEqualsToken: return row => a(row) === b(row)
        case ts.SyntaxKind.ExclamationEqualsEqualsToken: return row => a(row) !== b(row)
        case ts.SyntaxKind.AmpersandAmpersandToken: return row => a(row) && b(row)
        case ts.SyntaxKind.BarBarToken: return row => a(row) || b(row)
        case ts.SyntaxKind.GreaterThanToken:
          assert.ok(ts.isNumericLiteral(node.right) && node.right.text === '0' && keys.length === 1)
          assert.ok([...literals].every(v => typeof v === 'number'))
          return row => a(row) > 0
      }
      assert.fail('Unsupported counting operator')
    }
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression)) {
        const helper = name(node.expression)
        captures.add(helper)
        const arg = lower(call(node, helper, 1)[0])
        if (helper === 'isCitationStateMeasured') {
          assert.ok(states.every(value => literals.has(value)))
          const measured = imported(tree, helper)
          return row => measured(arg(row))
        }
        assert.equal(helper, 'isStance')
        assert.ok(outcomes.every(value => literals.has(value)))
        const stances = stanceLabels(tree)
        return row => stances.includes(arg(row))
      }
      assert.ok(ts.isPropertyAccessExpression(node.expression))
      if (name(node.expression.name) === 'includes') {
        const set = name(node.expression.expression)
        captures.add(set)
        const values = literalList(tree, set)
        assert.ok(values.every(value => literals.has(value)))
        const arg = lower(method(node, set, 'includes', 1)[0])
        return row => values.includes(arg(row))
      }
      return projection(keyOf(node))
    }
    assert.ok(ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
    if (ts.isElementAccessExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      assert.ok(!node.questionDotToken)
      return projection(keyOf(node.expression) + '[' + keyOf(node.argumentExpression) + ']')
    }
    if (ts.isCallExpression(node.expression)) {
      assert.ok(node.questionDotToken && name(node.name) === 'type')
      assert.equal(name(call(node.expression, 'asRecord', 1)[0]), item)
      imported(tree, 'asRecord')
      captures.add('asRecord')
      return projection('asRecord($)?.type')
    }
    if (ts.isPropertyAccessExpression(node) && keyOf(node).startsWith('$')) return projection(keyOf(node))
    captures.add(name(node.expression))
    return constant(enumValue(tree, node))
  }
  const predicate = lower(fn.body)
  assert.ok(!captures.has(item), 'Shadowed count binding ' + item)
  for (const row of rows) {
    assert.equal(Boolean(predicate(row)), expected(...row), 'Count disagrees for ' + row.map(String).join(', '))
  }
}

const registry = []
function register(unit, file, identifier, prove) {
  registry.push({ file: 'packages/' + unit + '/src/' + file + '.ts', identifier, prove })
}

export function countSites() {
  const sites = new Map()
  for (const { tree, rule: { file, identifier, prove } } of proofSources(registry)) {
    const block = owner(tree, identifier).body
    let label = identifier
    function count(metric, source, model, value) {
      label = identifier + '.' + metric
      const fn = callback(field(value ?? output(block, metric), 'length'), 'filter', source)
      verify(tree, fn, model)
      const start = fn.getStart(tree)
      const key = file + '#' + start
      assert.ok(!sites.has(key), 'Duplicate count callback')
      sites.set(key, { file, start, owner: identifier, metric, population: source, inputs: Object.keys(model.columns) })
    }
    try {
      const before = sites.size
      prove({ tree, block, count })
      assert.ok(sites.size > before)
    } catch (error) {
      throw new Error(file + '#' + label + ': ' + error.message, { cause: error })
    }
  }
  return [...sites.values()]
}

const api = 'api-routes'
const cli = 'canonry'
const sentiment = 'integration-typesafe'
const labels = ['favorable', 'mixed', 'unfavorable']
const outcomes = Object.values(contracts.SentimentOutcomes)

// Check both the iteration population and the helper used to exclude
// abstentions. A swapped reference/prediction would invert FP and FN.
function stanceLabels(tree) {
  assert.equal(declarations(tree).get('isStance'), 1)
  assert.ok(!declarations(tree).has('Object'))
  const actual = literalList(tree, 'STANCES')
  assert.deepEqual([...actual].sort(), labels)
  const fn = owner(tree, 'isStance')
  assert.ok(!fn.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword))
  assert.equal(fn.body.statements.length, 1)
  const arg = name(one(fn.parameters, 'outcome').name)
  const some = callback(returned(fn.body), 'some', 'STANCES')
  assert.notEqual(arrow(some), arg)
  const body = some.body
  assert.ok(ts.isBinaryExpression(body) && body.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
  assert.deepEqual([name(body.left), name(body.right)].sort(), [arrow(some), arg].sort())
  return actual
}

function perStance(tree, node) {
  stanceLabels(tree)
  const map = callback(method(node, 'Object', 'fromEntries', 1)[0], 'map', 'STANCES')
  assert.equal(arrow(map), 'stance')
  const tuple = ts.isBlock(map.body) ? returned(map.body) : map.body
  assert.ok(ts.isArrayLiteralExpression(tuple) && tuple.elements.length === 2 && name(tuple.elements[0]) === 'stance')
  return [map.body, tuple.elements[1]]
}

register(sentiment, 'evaluation', 'stanceCounts', ({ tree, block, count }) => {
  const [body, report] = perStance(tree, returned(block))
  const inputs = { '$.adjudication.outcome': outcomes, '$.prediction.outcome': outcomes, stance: labels }
  const matrix = [[null, 'falsePositive'], ['falseNegative', 'truePositive']]
  for (const metric of ['truePositive', 'falsePositive', 'falseNegative']) {
    const model = table(inputs, (actual, predicted, label) => matrix[Number(actual === label)][Number(predicted === label)] === metric)
    count(metric, 'rows', model, output(body, metric, report))
  }
})

register(sentiment, 'evaluation', 'score', ({ tree, block, count }) => {
  const metrics = output(block, 'metrics')
  const expected = '$.adjudication.outcome'
  const predicted = '$.prediction.outcome'
  const subject = '$.adjudication.correctSubject'
  const valid = '$.adjudication.judgeable'
  const eligible = table({ [expected]: outcomes, [subject]: flags, [valid]: flags },
    (actual, correct, judgeable) => correct && judgeable && labels.includes(actual))
  const populations = {
    eligible,
    accepted: table({ [predicted]: outcomes }, value => [...labels, 'factual'].includes(value)),
    measuredJudgments: table({ [predicted]: outcomes }, value => labels.includes(value)),
    favorable: table({ [predicted]: outcomes }, value => value === 'favorable'),
  }
  for (const [population, model] of Object.entries(populations)) {
    verify(tree, callback(local(block, population), 'filter', 'rows'), model)
  }
  function proportion(metric, population, model, source = metrics) {
    const [part, whole] = call(output(block, metric, source), 'proportion', 2)
    assert.equal(path(whole), population + '.length')
    count(metric, population, model, part)
  }
  const share = property(metrics, 'favorableShareError')
  proportion('expectedShare', 'eligible', accepts(expected, 'favorable'), share)
  proportion('measuredShare', 'measuredJudgments', accepts(predicted, 'favorable'), share)
  proportion('correctSubjectPrecision', 'accepted', table({ [subject]: flags }, Boolean))
  proportion('favorablePrecision', 'favorable', table({ [subject]: flags, [expected]: outcomes },
    (correct, actual) => correct && actual === 'favorable'))
  const [, abstentions] = perStance(tree, property(returned(block), 'abstentionsByStance'))
  count('abstentionsByStance', 'eligible', table({ [expected]: outcomes, [predicted]: outcomes, stance: labels },
    (actual, predicted, label) => label === actual && !labels.includes(predicted)), abstentions)
})

register('contracts', 'measurement-plan', 'measurementPlanCounts', ({ count }) => {
  count('baselineEdges', 'plan.usageEdges', accepts('$.kind', 'baseline'))
  count('targetEdges', 'plan.usageEdges', accepts('$.kind', 'target'))
})
register(api, 'measurement-draft-repo', 'draftCounts', ({ count }) => {
  count('includedTargets', 'authoring.targets', accepts('$.status', 'included'))
  count('unclassifiedAssignments', 'authoring.assignments', accepts('$.queryClass', 'unclassified'))
})
register(api, 'measurement-group-import', 'countsFromRows', ({ count, block }) => {
  const tally = local(block, 'count')
  assert.equal(arrow(tally), 'status')
  const labels = ['matched', 'ambiguous', 'unmatched', 'invalid', 'duplicate', 'proposed', 'excluded']
  for (const label of labels) {
    const [arg] = call(output(block, label + 'Rows'), 'count', 1)
    assert.ok(ts.isStringLiteral(arg) && arg.text === label)
  }
  count('count', 'rows', table({ '$.status': [...labels, other], status: labels }, (a, b) => a === b), tally.body)
  count('groupsToCreate', 'groupChanges', accepts('$.action', 'create'))
  count('groupsToExtend', 'groupChanges', accepts('$.action', 'extend'))
})
register(api, 'measurement-report', 'completeness', ({ count }) => {
  count('sourceCompleteObservations', 'observations', flag('$.sourceComplete'))
  count('citationNotMeasuredObservations', 'observations', flag('$.citationMeasured', false))
})
register(api, 'measurement-draft-compile', 'diffCompiledPlans', ({ count, block }) => {
  for (const [id, plan] of [['before', 'active'], ['after', 'candidate']]) {
    assert.equal(name(call(local(block, id), 'assignmentClasses', 1)[0]), plan)
  }
  count('removedAssignments', '...before.keys()', flag('after.has($)', false),
    output(block, 'removed', property(returned(block), 'assignments')))
})

for (const id of ['coverageRate', 'indexedScopeCitationRate']) {
  register(api, 'measurement-report', id, ({ count, block, tree }) => {
    const basis = local(block, 'basis')
    if (id === 'coverageRate') assert.deepEqual(call(basis, 'sourceCompleteSlots', 2).map(name), ['slots', 'prepared'])
    else verify(tree, callback(basis, 'filter', 'slots'), flag('indexes.sourceCompleteSlotIds.has($.id)'))
    const [part, population, checked] = call(returned(block), 'citationRateOverBasis', 4)
    assert.deepEqual([name(part), name(population), path(checked)], ['numerator', 'slots', 'basis.length'])
    count('numerator', 'basis', flag('assignedSlots.has($.id)', true), local(block, 'numerator'))
  })
}
register(api, 'measurement-report', 'targetCoverageRate', ({ count, block }) => {
  assert.equal(path(output(block, 'denominator')), 'sortedUnique(targetIds).length')
  count('numerator', 'sortedUnique(targetIds)', flag('citedTargets.has($)', true))
})
register(api, 'measurement-report', 'mentionRate', ({ count, block }) => {
  assert.deepEqual(call(returned(block), 'attributableMentionRate', 3).map(path), ['numerator', 'slots.length', 'unattributed'])
  for (const [metric, set] of [['numerator', 'mentionedTargetIds'], ['unattributed', 'unknownMentionTargetIds']]) {
    const input = 'prepared.observationsBySlot.get($.id)?.' + set + '.has(target.id)'
    count(metric, 'slots', table({ [input]: [...flags, undefined] }, value => value === true), local(block, metric))
  }
})
register(api, 'measurement-report', 'targetMentionRate', ({ count, block }) => {
  assert.deepEqual(call(returned(block), 'attributableMentionRate', 3).map(path), ['numerator', 'answered.length', 'unattributed'])
  const unknown = local(block, 'unattributed')
  assert.ok(ts.isConditionalExpression(unknown) && name(unknown.condition) === 'unknown')
  assert.ok(ts.isNumericLiteral(unknown.whenFalse) && unknown.whenFalse.text === '0')
  count('unattributed', 'answered', flag('unknown.has($.id)', true), unknown.whenTrue)
  count('numerator', 'answered', flag('mentioned.has($.id)', true), local(block, 'numerator'))
})

register(api, 'analytics', 'computeProviderMetric', ({ count }) => {
  count('mentionedCount', 'snapshots', flag('$.resolvedMentioned'))
  count('cited', 'snapshots', table({ '$.citationState': states }, state => state === 'cited'))
  count('citationNotMeasured', 'snapshots', table({ '$.citationState': states }, state => state === 'not-measured'))
})
register(api, 'organic-evidence', 'buildOrganicEvidence', ({ count, block, tree }) => {
  const visibility = output(block, 'visibility')
  assert.ok(ts.isConditionalExpression(visibility) && visibility.whenFalse.kind === ts.SyntaxKind.NullKeyword)
  const state = callback(local(block, 'citationStates'), 'map', 'snapshots')
  imported(tree, 'readCitationState')
  assert.equal(name(call(state.body, 'readCitationState', 1)[0]), arrow(state))
  const observed = key => property(visibility.whenTrue, key)
  count('mentionedPairs', 'snapshots', accepts('$.answerMentioned', true), observed('mentionedPairs'))
  count('citedPairs', 'citationStates', table({ $: states }, s => s === 'cited'), observed('citedPairs'))
  count('citationNotMeasuredPairs', 'citationStates', table({ $: states }, s => s === 'not-measured'), observed('citationNotMeasuredPairs'))
})
register(cli, 'snapshot-service', 'buildSnapshotSummary', ({ count, block, tree }) => {
  verify(tree, callback(local(block, 'successfulResults'), 'filter', 'allResults'),
    table({ '$.error': [undefined, null, '', other] }, error => !error))
  verify(tree, callback(local(block, 'citationMeasured'), 'filter', 'successfulResults'),
    table({ '$.citationMeasured': [...flags, undefined] }, measured => measured !== false))
  assert.equal(path(output(block, 'totalComparisons')), 'successfulResults.length')
  assert.equal(path(output(block, 'citationComparisons')), 'citationMeasured.length')
  count('mentionCount', 'successfulResults', flag('$.mentioned'))
  count('citationCount', 'citationMeasured', flag('$.cited'))
})

register(api, 'visibility-compare', 'computeVisibilityCompare', ({ count, block, tree }) => {
  const basket = property(returned(block), 'basket')
  for (const side of ['from', 'to']) {
    const key = side === 'from' ? 'excludedFromOnly' : 'excludedToOnly'
    count(key, '...' + side + 'Obs.queryIds', flag('queriesBoth.has($)', false), property(basket, key))
  }
  const period = local(block, 'classPeriod')
  assert.ok(ts.isArrowFunction(period) && !period.modifiers)
  assert.deepEqual(period.parameters.map(p => name(p.name)), ['snapshots', 'queryClass', 'signal'])
  const citations = { '$.citationState': [...states, '', other] }
  const source = {
    ...citations,
    '$.citationChecked': [...flags, undefined],
    '$.retrievalStatus': [...Object.values(contracts.RetrievalStatuses), undefined, null],
  }
  function exclusion(metric, model) {
    const guard = local(period.body, metric)
    assert.ok(ts.isConditionalExpression(guard) && ts.isNumericLiteral(guard.whenFalse) && guard.whenFalse.text === '0')
    const test = guard.condition
    assert.ok(ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
    assert.ok(name(test.left) === 'signal' && ts.isStringLiteral(test.right) && test.right.text === 'cited')
    count(metric, 'selected', model, guard.whenTrue)
  }
  exclusion('notMeasured', table(citations, state => state === 'not-measured'))
  exclusion('noRetrieval', table(source, (state, checked, search) =>
    search === 'not-used' && checked !== false && state !== 'not-measured'))
  // A missing mention decision cannot depress a rate. A missing search
  // decision is admissible unless the provider explicitly did not search.
  const mention = { '$.answerMentioned': [...flags, null], signal: ['mention', 'cited'] }
  verify(tree, callback(local(period.body, 'checked'), 'filter', 'selected'),
    table({ ...source, ...mention }, (state, checked, search, answer, signal) =>
      signal === 'mention' ? answer !== null : ![state === 'not-measured', checked === false, search === 'not-used'].includes(true)))
  count('numerator', 'checked', table({ ...citations, ...mention }, (state, answer, signal) =>
    signal === 'mention' ? answer === true : state === 'cited'), local(period.body, 'numerator'))
})
register(api, 'citations', 'computeCitationVisibility', ({ count, block }) => {
  const summary = output(block, 'summary')
  count('providersCitationNotMeasured', '...providersAnswering', flag('providersCitationMeasured.has($)', false),
    property(summary, 'providersCitationNotMeasured'))
})

// A parse failure costs quota but leaves a missing slot. A duplicate has
// already been recorded, so it contributes to none of these three totals.
register(cli, 'job-runner', 'tallyBatchLedger', ({ count, block }) => {
  // A pending request has no outcome and is not an ingested line.
  const handled = local(block, 'handled')
  assert.ok(ts.isCallExpression(handled) && !handled.questionDotToken)
  const loaded = field(handled.expression, 'flatMap')
  assert.ok(ts.isCallExpression(loaded) && !loaded.questionDotToken && !loaded.arguments.length)
  field(loaded.expression, 'all')
  const project = one(handled.arguments, 'ledger row')
  const row = arrow(project)
  const branch = project.body
  assert.ok(ts.isConditionalExpression(branch) && ts.isBinaryExpression(branch.condition))
  const { left, operatorToken, right } = branch.condition
  assert.ok(operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && right.kind === ts.SyntaxKind.NullKeyword)
  assert.equal(name(field(left, 'outcome')), row)
  assert.ok(ts.isArrayLiteralExpression(branch.whenTrue) && branch.whenTrue.elements.length === 0)
  assert.ok(ts.isArrayLiteralExpression(branch.whenFalse))
  assert.equal(name(field(one(branch.whenFalse.elements, 'outcome'), 'outcome')), row)
  const buckets = {
    recorded: ['recordedCount'],
    duplicate: [],
    parse_failed: ['notRecorded'],
    errored: ['notRecorded', 'unbilled'],
    expired: ['notRecorded', 'unbilled'],
    canceled: ['notRecorded', 'unbilled'],
  }
  const outcomes = Object.values(contracts.ProviderBatchRequestOutcomes)
  assert.deepEqual(new Set(outcomes), new Set(Object.keys(buckets)))
  assert.equal(path(property(returned(block), 'ingestedCount')), 'handled.length')
  for (const metric of ['recordedCount', 'notRecorded', 'unbilled']) {
    count(metric, 'handled', table({ $: outcomes }, outcome => buckets[outcome].includes(metric)))
  }
})
register(cli, 'run-telemetry', 'runUsageProps', ({ count, block }) => {
  const dispatch = [...Object.values(contracts.ProviderDispatchModes), null]
  count('batchCalls', 'counted', table({ '$.dispatchMode': dispatch }, mode => mode === 'batch'),
    property(output(block, 'usage'), 'batchCalls'))
})
register(cli, 'research-runner', 'finalizeResearchRun', ({ count, block }) => {
  const metrics = { completed: 'completed', failed: 'failed', waiting: 'waiting-upstream' }
  assert.deepEqual(call(output(block, 'status'), 'finalResearchRunStatus', 3).map(name), Object.keys(metrics))
  for (const [metric, status] of Object.entries(metrics)) {
    count(metric, 'rows', accepts('$.status', status), local(block, metric))
  }
})

// A request estimate includes every slot. A scheduled request must survive
// both availability and the admission check. Cross two distinct provider
// IDs and the empty string to cover equality, inequality and truthiness.
register(api, 'run-queue', 'previewManualRun', ({ count, block, tree }) => {
  const admission = table({ 'available.has($.provider)': flags, 'admission.providers[$.provider]': [undefined, other] },
    (available, failure) => available && failure === undefined)
  verify(tree, callback(local(block, 'called'), 'filter', 'slots'), admission)
  const engines = output(block, 'engines')
  assert.ok(ts.isCallExpression(engines) && !engines.questionDotToken)
  const [providers] = call(field(engines.expression, 'map'), 'sortedUnique', 1)
  const project = callback(providers, 'map', 'slots')
  assert.equal(name(field(project.body, 'provider')), arrow(project))
  const engine = one(engines.arguments, 'provider')
  assert.equal(arrow(engine), 'provider')
  const projection = unwrap(engine.body)
  assert.equal(name(property(projection, 'provider')), 'provider')
  const ids = ['', Symbol('a'), Symbol('b')]
  const provider = table({ '$.provider': ids, provider: ids }, (item, key) => item === key)
  for (const [metric, population] of [['requestCount', 'called'], ['expectedRequestCount', 'slots']]) {
    assert.equal(path(property(returned(block), metric)), population + '.length')
    count(metric, population, provider, property(projection, metric))
  }
})

for (const [unit, fn] of [['provider-openai', 'extractUsageFromRaw'], ['provider-muse', 'extractUsage']]) {
  register(unit, 'normalize', fn, ({ count, block }) => {
    const output = local(block, 'output')
    assert.ok(ts.isConditionalExpression(output) && ts.isArrayLiteralExpression(output.whenFalse) && !output.whenFalse.elements.length)
    assert.equal(path(unwrap(output.whenTrue)), 'rawResponse.output')
    assert.equal(path(method(output.condition, 'Array', 'isArray', 1)[0]), 'rawResponse.output')
    const input = unit === 'provider-muse' ? 'asRecord($)?.type' : '$?.type'
    count('searchCount', 'output', accepts(input, 'web_search_call'))
  })
}
register('provider-perplexity', 'normalize', 'extractAgentUsage', ({ count, block }) => {
  const choice = output(block, 'searchCount')
  assert.ok(ts.isConditionalExpression(choice) && ts.isBinaryExpression(choice.condition))
  const { left, operatorToken, right } = choice.condition
  assert.ok(ts.isTypeOfExpression(left) && ts.isStringLiteral(right) && right.text === 'number')
  assert.equal(operatorToken.kind, ts.SyntaxKind.EqualsEqualsEqualsToken)
  assert.ok(left.expression.questionDotToken && name(left.expression.expression) === 'webSearch' && name(left.expression.name) === 'invocation')
  assert.equal(path(call(choice.whenTrue, 'usageCount', 1)[0]), 'webSearch.invocation')
  count('searchCount', 'agentOutput(response)', accepts('$.type', 'search_results'), choice.whenFalse)
})

for (const [unit, title] of [['visibility-score', 'buildVisibilityScore'], ['mention-coverage', 'buildMentionCoverage']]) {
  register('intelligence', unit, title, ({ count, block }) => {
    const observed = local(block, 'runProviders')
    assert.ok(ts.isNewExpression(observed) && name(observed.expression) === 'Set')
    const provider = callback(one(observed.arguments, 'providers'), 'map', 'snapshots')
    assert.equal(name(field(provider.body, 'provider')), arrow(provider))
    const partial = call(local(block, 'isPartialProviderRun'), 'partialProviderRun', 2)
    assert.deepEqual(partial.map(path), ['options.configuredApiProviders.length', 'runApiProviderCount'])
    count('runApiProviderCount', 'options.configuredApiProviders', flag('runProviders.has($)'), local(block, 'runApiProviderCount'))
  })
}

const positive = key => table({ [key]: [-Infinity, -1, 0, 1, Infinity, NaN] }, n => n > 0)
register(api, 'gbp-summary', 'computeKeywordCoverage', ({ count }) => {
  count('thresholdedCount', 'rows', table({ '$.valueCount': [null, -1, 0, 1, NaN] }, value => value === null))
})
register(api, 'gbp-summary', 'summarizeLodging', ({ count }) => {
  count('populatedLodgingCount', 'rows', positive('$.populatedGroupCount'))
})
register(api, 'visibility-report-reader', 'uncheckedSourceEvidence', ({ count }) => {
  count('citedAnswers', 'cited', positive('$.length'))
})
register(api, 'journeys', 'visitorDto', ({ count }) => {
  count('aiVisitCount', 'visits', accepts('$.entryClass', 'ai'))
})
register('contracts', 'agent-evaluation', 'evaluateAgentTrace', ({ count }) => {
  count('passedChecks', 'checks', flag('$.passed'))
})
register('contracts', 'model-pointers', 'evaluateModelPointerExposure', ({ count }) => {
  count('unverifiedChangeCount', 'matches', flag('$.confirmed', false))
})
register(cli, 'cited-url-capture', 'captureCitedUrls', ({ count }) => {
  count('resolvedCount', 'acceptedPerSource', table({ $: [undefined, '', other] }, value => typeof value !== 'undefined'))
})

// Intermediate counts used in subsequent decisions or rendered on the CLI.
// Their contracts end at the named local, before rendering or arithmetic.
function locals(unit, file, fn, source, checks) {
  register(unit, file, fn, ({ count, block }) => {
    for (const [metric, model] of Object.entries(checks)) count(metric, source, model, local(block, metric))
  })
}

locals(api, 'composites', 'buildRunStatusScore', 'allRuns', { visibilityRunCount: accepts('$.kind', 'answer-visibility') })
locals(api, 'project-setup', 'checkStateOf', 'statuses', { results: accepts('$', 'completed', 'partial') })
locals(api, 'doctor/checks/seo-refresh', 'refreshReason', 'tasks', {
  partial: accepts('$.status', 'partial'), cancelled: accepts('$.status', 'cancelled'),
})
locals(api, 'measurement-discovery-v2', 'jaccard', '...left', { shared: flag('right.has($)') })
locals(api, 'visibility-report-reader', 'summary', 'targetRows', {
  notMeasuredNoSources: flag('$.noSourcesOnly'), notMeasuredUnchecked: flag('$.uncheckedOnly'),
})
locals('intelligence', 'content-targets', 'slugMatchesQuery', 'queryTokens', { overlap: flag('slugTokens.has($)') })
locals(cli, 'commands/evidence', 'showEvidence', 'latestStates', { cited: accepts('$', 'cited') })
locals(cli, 'commands/ads', 'printActivation', 'result.steps', { activeSteps: accepts('$.state', 'active') })
locals(cli, 'commands/google-marketing', 'googleAdsPerformance', 'result.daily', { filled: accepts('$.origin', 'filled') })
locals(cli, 'commands/web-analytics', 'printAiReferrals', 'result.days', { unmeasured: flag('$.measured', false) })

const deploy = { deployed: accepts('$.status', 'deployed'), stripped: accepts('$.status', 'stripped'), failed: accepts('$.status', 'failed') }
locals(cli, 'commands/wordpress', 'wordpressSchemaDeploy', 'result.results', { ...deploy, skipped: accepts('$.status', 'skipped') })
locals(api, 'wordpress', 'schemaDeployOutcome', 'results', { ...deploy, missing: accepts('$.status', 'skipped') })
locals(api, 'wordpress', 'metaWriteOutcome', 'results', {
  applied: accepts('$.status', 'applied'), manual: accepts('$.status', 'manual'), errored: accepts('$.status', 'skipped'),
})
