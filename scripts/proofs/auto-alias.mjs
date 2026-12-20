// Exact decisions on the scanner's counts. Text matching, label affinity,
// locale order and the wire precision produced by roundRatio are inputs.
// Integer and dyadic arithmetic is exact within the bounded scan window.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import * as policy from '../../packages/contracts/src/competitor-auto-aliases.ts'
import { fp } from './float.mjs'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, method, name } from './syntax.mjs'

const file = 'packages/contracts/src/competitor-auto-aliases.ts'
const none = '""'
const counts = { citingAnswers: 'Int', namingAnswers: 'Int', backgroundAnswers: 'Int', backgroundCitations: 'Int' }
const variables = {
  ...counts, nameCasedAnswers: 'Int', directPairs: 'Int', otherCompetitorPairs: 'Int', runs: 'Int', keyLength: 'Int',
  precision: 'Float64', measured: 'Bool', present: 'Bool', shape: 'Bool', affinity: 'Bool', rejected: 'Bool',
}
const operators = new Map([
  ['&&', 'and'], ['||', 'or'], ['<', '<'], ['>=', '>='], ['>', '>'], ['===', '='], ['!==', 'distinct'],
  ['*', '*'], ['+', '+'], ['-', '-'],
])

function single(parent, match) {
  const found = []
  function visit(node) {
    if (match(node)) found.push(node)
    node.forEachChild(visit)
  }
  visit(parent)
  assert.equal(found.length, 1)
  return found[0]
}
function local(parent, id) {
  const variable = single(parent, n => ts.isVariableDeclaration(n) && n.name.text === id)
  return declaration(variable.parent.parent)[1]
}

function compile(tree) {
  const sites = []
  const claims = []
  const bindings = declarations(tree)
  function claim(id, inputs, actual, expected) {
    claims.push({ name: 'autoAlias.' + id, variables: inputs, actual, expected })
  }
  function bind(id, ...args) {
    assert.equal(bindings.get(id), 1, id)
    const fn = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === id)
    assert.deepEqual([...fn.parameters].map(p => name(p.name)), args)
    sites.push({ file, start: fn.getStart() })
    return [...fn.body.statements]
  }
  const bound = policy.AUTO_ALIAS_SCAN_MAX_SNAPSHOTS
  assert.ok(Number.isSafeInteger(bound) && bound > 0 && Number.isSafeInteger(6 * bound * (bound + 2)))
  imported(tree, './ratio-unit.js', 'roundRatio', 'RatioUnits')
  assert.equal(bindings.get('isAutoAliasNameShaped'), 1)
  const lift = bind('belowLift', 'evidence', 'threshold')

  // Lower predicates from the actual decision tree, including early returns.
  // Null precision has separate presence and binary64 value variables.
  function expr(node, env) {
    const lower = part => expr(part, env)
    if (ts.isParenthesizedExpression(node)) return lower(node.expression)
    if (ts.isStringLiteral(node)) return JSON.stringify(node.text)
    if (ts.isNumericLiteral(node)) return node.text
    if (node.kind === ts.SyntaxKind.NullKeyword) return none
    if (ts.isIdentifier(node) && node.text.startsWith('AUTO_ALIAS_')) {
      assert.equal(bindings.get(node.text), 1)
      const value = policy[node.text]
      if (node.text.endsWith('_PRECISION')) return fp(value)
      assert.ok(Number.isSafeInteger(value * 4))
      return String(value)
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return '(not ' + lower(node.operand) + ')'
    const key = node.getText()
    if (Object.hasOwn(env, key)) return env[key]
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'belowLift') {
      const [subject, threshold] = call(node, 'belowLift', 2)
      assert.equal(name(subject), env.subject)
      return flow(lift, { ...fields('evidence'), threshold: lower(threshold) })
    }
    assert.ok(ts.isBinaryExpression(node), 'Unsupported alias expression ' + key)
    const op = operators.get(node.operatorToken.getText())
    assert.ok(op, key)
    const left = lower(node.left)
    const right = lower(node.right)
    if (op === 'or' && env.ranking) return `(ite (= ${left} 0) ${right} ${left})`
    if (op === '<' && right.startsWith('((_ to_fp')) return `(fp.lt ${left} ${right})`
    return `(${op} ${left} ${right})`
  }
  function fields(subject) {
    return {
      subject,
      ...Object.fromEntries([...Object.keys(counts), 'nameCasedAnswers', 'directPairs', 'otherCompetitorPairs', 'runs', 'precision']
        .map(id => [subject + '.' + id, id])),
      [subject + '.labelAffinity']: 'affinity', [subject + '.key.length']: 'keyLength',
      'isAutoAliasNameShaped(evidence.name)': 'shape', 'evidence.precision === null': '(not measured)',
      'evidence.rejection !== null': 'rejected', seen: 'present', 'seen.precision ?? 0': `(ite measured precision ${fp(0)})`,
    }
  }
  function flow(statements, env, fallback) {
    return statements.reduceRight((rest, s) => {
      if (ts.isReturnStatement(s)) return expr(s.expression, env)
      assert.ok(ts.isIfStatement(s) && !s.elseStatement && rest)
      const then = s.thenStatement
      return `(ite ${expr(s.expression, env)} ${flow(ts.isBlock(then) ? [...then.statements] : [then], env, rest)} ${rest})`
    }, fallback)
  }

  // Independent acceptance conditions, in documented refusal order.
  const check = rules => rules.reduceRight((rest, [pass, reason]) => `(ite ${pass} ${rest} "${reason}")`, none)
  const numerator = '(* (+ 2 backgroundAnswers) citingAnswers)'
  const denominator = '(* (+ 1 backgroundCitations) namingAnswers)'
  claim('admit', variables, flow(bind('candidateRejection', 'evidence'), fields('evidence')), check([
    ['shape', 'name-shape'], ['(>= directPairs 2)', 'too-few-pairs'], ['(>= runs 2)', 'too-few-runs'],
    ['(>= namingAnswers 3)', 'too-few-naming-answers'],
    [`(and measured (not (fp.lt precision ${fp(0.1)})))`, 'low-precision'],
    [`(>= ${numerator} (* 3 ${denominator}))`, 'low-lift'],
    ['(>= (* 4 nameCasedAnswers) (* 3 namingAnswers))', 'lowercase-usage'],
    ['(>= directPairs (+ otherCompetitorPairs otherCompetitorPairs))', 'other-competitor-dominates'],
  ]))
  const keep = check([
    [`(or (< namingAnswers 3) (and measured (not (fp.lt precision ${fp(0.05)}))))`, 'low-precision'],
    [`(or (< namingAnswers 3) (>= (* 2 ${numerator}) (* 3 ${denominator})))`, 'low-lift'],
    ['(or (< namingAnswers 3) (>= (* 2 nameCasedAnswers) namingAnswers))', 'lowercase-usage'],
    ['(or (< otherCompetitorPairs 2) (< otherCompetitorPairs (+ directPairs directPairs)))', 'other-competitor-dominates'],
    ['affinity', 'no-label-affinity'],
  ])
  claim('keep', variables, flow(bind('contradiction', 'seen'), fields('seen')), `(ite present ${keep} ${none})`)

  const status = flow(bind('passingStatus', 'evidence'), fields('evidence'))
  claim('status', variables, status, '(ite rejected "" (ite affinity (ite (>= keyLength 4) "apply" "needs-approval") "no-label-affinity"))')
  const [first, ...review] = bind('isReviewStatus', 'evidence')
  const [id, init] = declaration(first)
  assert.equal(name(call(init, 'passingStatus', 1)[0]), 'evidence')
  const isReview = flow(review, { [id]: status })
  claim('review', variables, isReview, '(and (not rejected) (or (not affinity) (< keyLength 4)))')

  // Subtraction of finite wire rates preserves the sign of their difference.
  // Compare order ranks, taking absent precision to zero, and allow any
  // localeCompare result including ties between distinct names.
  const ranking = flow(bind('strongestFirst', 'a', 'b'), {
    ranking: true, 'a.directPairs': 'pa', 'b.directPairs': 'pb',
    'a.precision ?? 0': '(ite ma ra 0)', 'b.precision ?? 0': '(ite mb rb 0)', 'a.name.localeCompare(b.name)': 'locale',
  })
  const ranks = { pa: 'Int', pb: 'Int', ra: 'Int', rb: 'Int', ma: 'Bool', mb: 'Bool', locale: 'Int' }
  claim('rank', ranks, `(ite (< ${ranking} 0) (- 1) (ite (> ${ranking} 0) 1 0))`,
    `(let ((a (ite ma ra 0)) (b (ite mb rb 0)))
      (ite (> pa pb) (- 1) (ite (< pa pb) 1 (ite (> a b) (- 1) (ite (< a b) 1
      (ite (< locale 0) (- 1) (ite (> locale 0) 1 0)))))))`)
  // One scoped fold step from an arbitrary prefix. Each use of sumInScope
  // below can therefore be represented by the sum on just the measured scopes.
  const accumulator = tree.statements.find(s => s.name?.text === 'createAutoAliasAccumulator')
  const scope = local(accumulator, 'inScope')
  const scores = single(accumulator, n => ts.isFunctionDeclaration(n) && n.name?.text === 'scoreSteps')
  const sum = local(scores, 'sumInScope')
  for (const [arrow, params] of [[scope, ['index', 'scope']], [sum, ['perScope', 'index']]]) {
    assert.ok(ts.isArrowFunction(arrow))
    assert.deepEqual([...arrow.parameters].map(p => name(p.name)), params)
    sites.push({ file, start: arrow.getStart() })
  }
  const selected = expr(scope.body, { 'competitors[index]!.scoped': 'scoped', 'scopes[scope]!.has(index)': 'member' })
  const [zero, each, result] = sum.body.statements
  assert.equal(sum.body.statements.length, 3)
  assert.ok(ts.isVariableStatement(zero) && zero.declarationList.declarations.length === 1)
  const [initial] = zero.declarationList.declarations
  assert.equal(name(initial.name), 'total')
  assert.equal(initial.initializer.getText(), '0')
  assert.ok(ts.isReturnStatement(result) && name(result.expression) === 'total')
  const loop = each.expression
  assert.ok(ts.isCallExpression(loop) && loop.arguments.length === 1 && loop.expression.getText() === 'perScope?.forEach')
  const [step] = loop.arguments
  assert.deepEqual([...step.parameters].map(p => name(p.name)), ['count', 'scope'])
  const [guard] = step.body.statements
  assert.ok(step.body.statements.length === 1 && ts.isIfStatement(guard) && !guard.elseStatement)
  const update = guard.thenStatement.expression
  assert.ok(ts.isBinaryExpression(update) && update.operatorToken.getText() === '+=' && name(update.left) === 'total')
  const condition = expr(guard.expression, { 'inScope(index, scope)': selected })
  const delta = expr(update.right, { count: 'count' })
  claim('scopes', { scoped: 'Bool', member: 'Bool', prefix: 'Int', count: 'Int' },
    `(ite ${condition} (+ prefix ${delta}) prefix)`, '(+ prefix (ite (and scoped (not member)) 0 count))')

  // Bind pair and sweep cardinalities to the two distinct Set keys, and
  // expose the measured totals and the masked subset as arbitrary counts.
  const record = local(accumulator, 'recordPair')
  for (const [field, key] of [['answers', 'answer.snapshotId'], ['sweeps', 'answer.sweepKey ?? answer.runId']]) {
    const init = single(record, n => ts.isPropertyAssignment(n) && n.name.text === field).initializer
    assert.ok(ts.isNewExpression(init) && name(init.expression) === 'Set' && !init.arguments.length)
    const usage = single(record, n => ts.isPropertyAccessExpression(n) && n.getText() === 'stats.' + field).parent
    assert.ok(name(usage.name) === 'add' && ts.isCallExpression(usage.parent) && usage.parent.arguments.length === 1)
    assert.equal(usage.parent.arguments[0].getText(), key)
  }
  const inputs = { answers: 'Int', cites: 'Int', raw: 'Int', masked: 'Int', hits: 'Int', cased: 'Int', hidden: 'Int', pairs: 'Int', sweeps: 'Int' }
  const env = {
    'sumInScope(answersPerScope, index)': 'answers', 'citingTotals[index]!': 'cites',
    'sumInScope(naming.get(key), index)': 'raw', 'sumInScope(maskedNaming.get(key)?.get(index), index)': 'masked',
    'citing.get(key)?.get(index) ?? 0': 'hits', 'stats.answers.size': 'pairs', 'stats.sweeps.size': 'sweeps',
    'sumInScope(nameCased.get(key), index)': 'cased', 'sumInScope(maskedNameCased.get(key)?.get(index), index)': 'hidden',
  }
  for (const id of ['namingAnswers', 'citingAnswers', 'measuredAnswers', 'backgroundAnswers', 'backgroundCitations']) {
    env[id] = expr(local(scores, id), env)
  }
  const precision = local(scores, 'precision')
  assert.ok(ts.isConditionalExpression(precision) && precision.whenFalse.kind === ts.SyntaxKind.NullKeyword)
  const [fraction, unit] = call(precision.whenTrue, 'roundRatio', 2)
  assert.ok(ts.isBinaryExpression(fraction) && fraction.operatorToken.getText() === '/')
  assert.deepEqual([name(fraction.left), name(fraction.right), unit.getText()], ['citingAnswers', 'namingAnswers', 'RatioUnits.fraction'])
  claim('precisionAvailable', inputs, expr(precision.condition, env), '(> raw masked)')
  const evidence = local(scores, 'evidence')
  assert.ok(ts.isObjectLiteralExpression(evidence) && evidence.properties.every(p => ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)))
  assert.ok(evidence.properties.some(p => ts.isShorthandPropertyAssignment(p) && p.name.text === 'precision'))
  for (const [field, expected] of Object.entries({
    namingAnswers: '(- raw masked)', citingAnswers: 'hits', nameCasedAnswers: '(- cased hidden)',
    backgroundAnswers: '(- (+ answers masked) raw)', backgroundCitations: '(- cites hits)', directPairs: 'pairs', runs: 'sweeps',
  })) {
    const matches = evidence.properties.filter(p => p.name.text === field)
    assert.equal(matches.length, 1)
    claim(field, inputs, expr(matches[0].initializer ?? matches[0].name, env), expected)
  }
  const reject = single(scores, n => ts.isBinaryExpression(n) && n.left.getText() === 'evidence.rejection')
  assert.equal(reject.operatorToken.getText(), '=')
  assert.equal(name(call(reject.right, 'candidateRejection', 1)[0]), 'evidence')
  const resolve = tree.statements.find(s => s.name?.text === 'resolveCompetitorAutoAliases')
  for (const list of ['fresh', 'unlisted']) {
    const sort = local(resolve, list)
    assert.ok(ts.isCallExpression(sort) && sort.expression.name.text === 'sort' && sort.arguments.length === 1)
    assert.equal(name(sort.arguments[0]), 'strongestFirst')
  }
  // Both planner lists must preserve evidence order and carry through the
  // same name. Review additionally excludes items with zero direct pairs.
  for (const [field, expected] of [
    ['candidates', '(and (not rejected) affinity (>= keyLength 4))'],
    ['review', '(and (not rejected) (>= directPairs 1) (or (not affinity) (< keyLength 4)))'],
  ]) {
    const list = single(local(resolve, 'entries'), n => ts.isPropertyAssignment(n) && n.name.text === field).initializer
    assert.ok(ts.isCallExpression(list) && list.expression.name.text === 'map' && list.arguments.length === 1)
    const [project] = list.arguments
    const [filter] = method(list.expression.expression, 'fresh', 'filter', 1)
    for (const fn of [project, filter]) {
      assert.ok(ts.isArrowFunction(fn) && !fn.modifiers && fn.parameters.length === 1 && name(fn.parameters[0].name) === 'item')
    }
    assert.equal(project.body.getText(), 'item.name')
    const actual = expr(filter.body, { 'passingStatus(item)': status, 'isReviewStatus(item)': isReview, 'item.directPairs': 'directPairs' })
    sites.push({ file, start: filter.getStart() })
    claim('plan.' + field, variables, actual, expected)
  }
  return { claims, sites }
}

function extract() {
  for (const { tree } of proofSources([{ file }])) return compile(tree)
}

export function autoAliasClaims() { return extract().claims }
export function autoAliasSites() { return extract().sites }
