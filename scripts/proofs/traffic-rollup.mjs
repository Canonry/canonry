// Two inductive steps over the actual referral maps. For each session key,
// retain the earliest best response and any paid evidence. For each hourly
// key, charge one session to exactly one class, preserving the partition.
// Keys, classifier results and follow-on decisions are inputs. Dense arrays
// bound all production counts by 2^32 - 1, so these additions are exact.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { LOCATION_REDIRECT_STATUSES } from '../../packages/contracts/src/http-status.ts'
import { AiReferralTrafficClasses } from '../../packages/contracts/src/traffic-class.ts'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, method, name } from './syntax.mjs'

const file = 'packages/integration-traffic/src/rollup.ts'
const evidence = ['referer-utm', 'click-id', 'utm', 'referer']
const ops = new Map([['===', '='], ['!==', 'distinct'], ['&&', 'and'], ['||', 'or'], ['>', '>'], ['>=', '>='], ['+', '+']])
const ite = (test, yes, no) => `(ite ${test} ${yes} ${no})`
const redirect = s => `(or (and (>= ${s} 301) (<= ${s} 303)) (= ${s} 307) (= ${s} 308))`
const traffic = {
  'AiReferralTrafficClasses.paid': 'true', 'AiReferralTrafficClasses.organic': 'false',
  // -1 represents null. No other status outside the five codes is a hop.
  isLocationRedirectStatus: s => '(or ' + [...LOCATION_REDIRECT_STATUSES].map(x => `(= ${s} ${x})`).join(' ') + ')',
}
const arities = { isLocationRedirectStatus: 1, evidenceRank: 1, preferReferralCandidate: 4, referralSessionClass: 2 }

function read(n, env) {
  const lower = expr => read(expr, env)
  if (ts.isParenthesizedExpression(n)) return lower(n.expression)
  if (n.kind === ts.SyntaxKind.NullKeyword) return '(- 1)'
  if (ts.isNumericLiteral(n)) {
    assert.ok(Number.isSafeInteger(Number(n.text)))
    return String(Number(n.text))
  }
  if (ts.isConditionalExpression(n)) return ite(lower(n.condition), lower(n.whenTrue), lower(n.whenFalse))
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) return '(not ' + lower(n.operand) + ')'
  if (ts.isBinaryExpression(n)) {
    const op = ops.get(n.operatorToken.getText())
    assert.ok(op, n.getText())
    return `(${op} ${lower(n.left)} ${lower(n.right)})`
  }
  if (ts.isCallExpression(n)) {
    const id = name(n.expression)
    assert.ok(Object.hasOwn(env, id) && typeof env[id] === 'function', id)
    return env[id](...call(n, id, arities[id]).map(lower))
  }
  const key = n.getText()
  assert.ok(Object.hasOwn(env, key) && typeof env[key] === 'string', key)
  return env[key]
}

function returned(stmt) {
  assert.ok(ts.isReturnStatement(stmt) && stmt.expression)
  return stmt.expression
}

function object(n) {
  assert.ok(ts.isObjectLiteralExpression(n))
  const fields = new Map()
  for (const p of n.properties) {
    assert.ok(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer)
    const key = name(p.name)
    assert.ok(!fields.has(key), key)
    fields.set(key, p.initializer ?? p.name)
  }
  return fields
}

function mergeClaims(fn) {
  // Lower the production evidence switch. The symbolic input is the index
  // in the independent weakest-to-strongest order above, never its score.
  const rank = fn('evidenceRank', 1)
  const [sw] = rank.body.statements
  assert.ok(rank.body.statements.length === 1 && ts.isSwitchStatement(sw))
  assert.equal(name(sw.expression), name(rank.parameters[0].name))
  const scores = new Map()
  for (const branch of sw.caseBlock.clauses) {
    assert.ok(ts.isCaseClause(branch) && ts.isStringLiteral(branch.expression) && branch.statements.length === 1)
    scores.set(branch.expression.text, read(returned(branch.statements[0]), {}))
  }
  assert.equal(scores.size, sw.caseBlock.clauses.length)
  assert.deepEqual([...scores.keys()].sort(), evidence.toSorted())
  const env = { ...traffic, evidenceRank: e => evidence.reduceRight((rest, label, i) =>
    ite(`(= ${e} ${i})`, scores.get(label), rest), '0') }
  for (const id of ['preferReferralCandidate', 'referralSessionClass']) {
    const decision = fn(id, arities[id])
    assert.equal(decision.body.statements.length, 1)
    const params = decision.parameters.map(p => name(p.name))
    const body = returned(decision.body.statements[0])
    env[id] = (...args) => read(body, { ...traffic, ...Object.fromEntries(params.map((p, i) => [p, args[i]])) })
  }

  const merge = fn('mergeReferralSession', 2)
  const variables = {}
  for (const [i, p] of merge.parameters.entries()) {
    const arg = name(p.name)
    variables['status' + i] = 'Int'
    variables['tier' + i] = 'Int'
    variables['paid' + i] = 'Bool'
    env[arg] = String(i)
    env[arg + '.status'] = 'status' + i
    env[arg + '.trafficClass'] = 'paid' + i
    env[arg + '.evidenceType'] = '(mod tier' + i + ' 4)'
  }
  const code = [...merge.body.statements]
  const result = returned(code.pop())
  for (const stmt of code) {
    const [id, init] = declaration(stmt)
    assert.ok(!Object.hasOwn(env, id))
    env[id] = read(init, env)
  }
  assert.ok(ts.isObjectLiteralExpression(result) && result.properties.length === 2)
  const [winner, paid] = result.properties
  assert.ok(ts.isSpreadAssignment(winner) && ts.isPropertyAssignment(paid) && name(paid.name) === 'trafficClass')
  // A landed response outranks every redirect, regardless of its evidence.
  const priority = i => `(+ ${ite(redirect('status' + i), 0, 4)} (mod tier${i} 4))`
  return [
    { name: 'referrals: first highest-priority response', variables, actual: read(winner.expression, env),
      expected: ite(`(>= ${priority(0)} ${priority(1)})`, 0, 1) },
    { name: 'referrals: paid survives either winner', variables,
      actual: read(paid.initializer, env), expected: '(not (and (not paid0) (not paid1)))' },
  ]
}

// Prove this for an arbitrary pre-existing bucket. A missing bucket has
// zero counts, including any social bucket created by the raw-hit pass.
function charge(loop, prefix, totals) {
  const social = prefix === 'socialReferral'
  const map = prefix + 'Buckets'
  const sessions = prefix + 'Sessions'
  const paid = prefix + 'PaidSessions'
  const organic = prefix + 'OrganicSessions'
  method(loop.expression, sessions, 'values', 0)
  assert.ok(!loop.awaitModifier && loop.initializer.flags & ts.NodeFlags.Const)
  assert.equal(loop.initializer.declarations.length, 1)
  const item = name(loop.initializer.declarations[0].name)
  const variables = { status: 'Int', tagged: 'Bool', priorPaid: 'Int', priorOrganic: 'Int',
    bucketPaid: 'Int', bucketOrganic: 'Int', exists: 'Bool' }
  const before = {
    [paid]: 'priorPaid', [organic]: 'priorOrganic',
    paidHits: ite('exists', 'bucketPaid', 0), organicHits: ite('exists', 'bucketOrganic', 0),
    hits: ite('exists', '(+ bucketPaid bucketOrganic)', 0),
  }
  const env = { ...traffic, [item + '.status']: 'status', [item + '.trafficClass']: 'tagged' }
  const steps = [...loop.statement.statements]
  let bucket, key, fields
  let active = 'true'
  if (social) {
    const skip = steps.shift()
    assert.ok(ts.isIfStatement(skip) && !skip.elseStatement && ts.isContinueStatement(skip.thenStatement) && !skip.thenStatement.label)
    active = '(not ' + read(skip.expression, env) + ')'
    const [id, lookup] = declaration(steps.shift())
    assert.equal(name(call(lookup, 'socialBucket', 1)[0]), item)
    bucket = id
  } else {
    const [id, tuple] = declaration(steps.shift())
    key = id
    assert.ok(ts.isCallExpression(tuple) && ts.isPropertyAccessExpression(tuple.expression))
    assert.ok(ts.isArrayLiteralExpression(tuple.expression.expression) && name(tuple.expression.name) === 'join')
    assert.ok(tuple.arguments.length === 1 && ts.isStringLiteral(tuple.arguments[0]) && tuple.arguments[0].text.length > 0)
    const columns = tuple.expression.expression.elements.map(field => {
      if (ts.isBinaryExpression(field)) {
        assert.ok(field.operatorToken.getText() === '??' && ts.isStringLiteral(field.right) && field.right.text === 'null')
        assert.equal(name(field.left.name), 'status')
        field = field.left
      }
      assert.ok(ts.isPropertyAccessExpression(field) && name(field.expression) === item)
      return name(field.name)
    })
    assert.deepEqual(columns.sort(), ['evidenceType', 'landingPathNormalized', 'product', 'sourceDomain', 'status', 'tsHour'])
    const extract = steps.shift()
    assert.ok(ts.isVariableStatement(extract) && extract.declarationList.flags & ts.NodeFlags.Const)
    const [record] = extract.declarationList.declarations
    assert.equal(extract.declarationList.declarations.length, 1)
    assert.ok(name(record.initializer) === item && ts.isObjectBindingPattern(record.name) && record.name.elements.length === 2)
    const [tag, rest] = record.name.elements
    assert.ok(!tag.initializer && !tag.dotDotDotToken && name(tag.propertyName ?? tag.name) === 'trafficClass')
    assert.ok(rest.dotDotDotToken && !rest.initializer)
    fields = name(rest.name)
    env[name(tag.name)] = 'tagged'
  }

  // Lower both arms. A new bucket writes all measures, while += mutates
  // the selected record or a report counter under its enclosing guards.
  const state = { ...before }
  const requiresBucket = []
  const inserts = []
  function write(key, value, guard) {
    assert.ok(Object.hasOwn(state, key), key)
    state[key] = ite(guard, value, state[key])
  }
  function step(s, guard) {
    if (ts.isBlock(s)) {
      for (const child of s.statements) step(child, guard)
      return
    }
    if (ts.isIfStatement(s)) {
      const test = read(s.expression, env)
      step(s.thenStatement, `(and ${guard} ${test})`)
      if (s.elseStatement) step(s.elseStatement, `(and ${guard} (not ${test}))`)
      return
    }
    if (ts.isVariableStatement(s)) {
      assert.equal(guard, active)
      const [id, init] = declaration(s)
      if (ts.isCallExpression(init)) {
        assert.ok(!bucket)
        assert.equal(name(method(init, map, 'get', 1)[0]), key)
        bucket = id
        env[id] = 'exists'
      } else {
        env[id] = read(init, env)
      }
      return
    }
    assert.ok(ts.isExpressionStatement(s))
    const n = s.expression
    if (ts.isBinaryExpression(n)) {
      assert.equal(n.operatorToken.getText(), '+=')
      const left = n.left
      let target
      if (ts.isPropertyAccessExpression(left)) {
        assert.equal(name(left.expression), bucket)
        if (!social) requiresBucket.push(guard)
        target = name(left.name)
        assert.ok(['paidHits', 'organicHits', 'hits'].includes(target))
      } else {
        target = name(left)
        assert.ok(target === paid || target === organic)
      }
      write(target, `(+ ${state[target]} ${read(n.right, env)})`, guard)
      return
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const [other, field, projection] = call(n, 'incrementBucket', 3)
      assert.ok(['topAiReferrers', 'topAiReferralLandingPaths'].includes(name(other)))
      for (const value of [field, ...object(projection).values()]) {
        assert.ok(ts.isPropertyAccessExpression(value) && name(value.expression) === item)
      }
      return
    }
    assert.ok(!social && bucket)
    inserts.push(guard)
    const [index, fresh] = method(n, map, 'set', 2)
    assert.equal(name(index), key)
    assert.ok(ts.isObjectLiteralExpression(fresh) && fresh.properties.length === 4)
    const [spread, ...counters] = fresh.properties
    assert.ok(ts.isSpreadAssignment(spread) && name(spread.expression) === fields)
    assert.deepEqual(counters.map(p => name(p.name)).sort(), ['hits', 'organicHits', 'paidHits'])
    for (const p of counters) write(name(p.name), read(p.initializer, env), guard)
  }
  for (const stmt of steps) step(stmt, active)
  assert.ok(bucket)

  // AI retains redirect-only sessions for the separate redirect report.
  // Social retains them in rawHits only. All landed sessions must count.
  const eligible = social ? '(not ' + redirect('status') + ')' : 'true'
  const paidDelta = ite(`(and ${eligible} tagged)`, 1, 0)
  const organicDelta = ite(`(and ${eligible} (not tagged))`, 1, 0)
  const published = { [paid]: state[paid], [organic]: state[organic] }
  if (!social) published[sessions + '.size'] = '(+ priorPaid priorOrganic 1)'
  const claim = (label, actual, expected) => ({ name: prefix + ': ' + label, variables, actual, expected })
  const claims = [
    claim('paid total', read(totals.get(paid), published), `(+ priorPaid ${paidDelta})`),
    claim('organic total', read(totals.get(organic), published), `(+ priorOrganic ${organicDelta})`),
    claim('session total', read(totals.get(sessions), published), `(+ priorPaid priorOrganic ${ite(eligible, 1, 0)})`),
    claim('paid bucket', state.paidHits, `(+ ${before.paidHits} ${paidDelta})`),
    claim('organic bucket', state.organicHits, `(+ ${before.organicHits} ${organicDelta})`),
    claim('bucket conservation', state.hits, `(+ ${state.paidHits} ${state.organicHits})`),
  ]
  if (!social) {
    assert.equal(inserts.length, 1)
    assert.ok(requiresBucket.length)
    claims.push(claim('create only missing buckets', inserts[0], '(not exists)'),
      claim('only update existing records', '(or ' + requiresBucket.join(' ') + ')', 'exists'))
  }
  return claims
}

function socialBase(fn) {
  assert.ok(ts.isArrowFunction(fn) && !fn.modifiers?.length && fn.parameters.length === 1)
  const [input, tuple, lookup, miss, result] = fn.body.statements
  assert.equal(fn.body.statements.length, 5)
  const [param] = fn.parameters
  assert.ok(!param.initializer && !param.dotDotDotToken)
  const [record] = input.declarationList.declarations
  assert.equal(input.declarationList.declarations.length, 1)
  assert.ok(ts.isObjectBindingPattern(record.name))
  assert.equal(name(record.initializer), name(param.name))
  const [key, index] = declaration(tuple)
  const [parts] = method(index, 'JSON', 'stringify', 1)
  assert.ok(ts.isArrayLiteralExpression(parts))
  const dimensions = ['tsHour', 'platform', 'sourceDomain', 'evidenceType', 'landingPathNormalized', 'status']
  assert.deepEqual(record.name.elements.map(p => {
    assert.ok(!p.initializer && !p.propertyName && !p.dotDotDotToken)
    return name(p.name)
  }).sort(), dimensions.toSorted())
  assert.deepEqual(parts.elements.map(name).sort(), dimensions.toSorted())
  const [value] = lookup.declarationList.declarations
  assert.equal(lookup.declarationList.declarations.length, 1)
  const bucket = name(value.name)
  assert.equal(name(method(value.initializer, 'socialReferralBuckets', 'get', 1)[0]), key)
  assert.ok(ts.isIfStatement(miss) && !miss.elseStatement)
  assert.ok(ts.isPrefixUnaryExpression(miss.expression) && miss.expression.operator === ts.SyntaxKind.ExclamationToken)
  assert.equal(name(miss.expression.operand), bucket)
  const [create, save] = miss.thenStatement.statements
  assert.equal(miss.thenStatement.statements.length, 2)
  const n = create.expression
  assert.ok(ts.isBinaryExpression(n) && name(n.left) === bucket && n.operatorToken.getText() === '=')
  const row = object(n.right)
  for (const field of dimensions) assert.equal(name(row.get(field)), field)
  for (const field of ['hits', 'rawHits', 'paidHits', 'organicHits']) assert.equal(read(row.get(field), {}), '0')
  assert.deepEqual(method(save.expression, 'socialReferralBuckets', 'set', 2).map(name), [key, bucket])
  assert.equal(name(returned(result)), bucket)
}

// Detect mutations or aliases outside the translated operations.
function restrictUses(roots, names, allowed = new Set()) {
  function visit(n) {
    if (ts.isIdentifier(n) && names.has(n.text)) assert.ok(allowed.has(n.getStart()), n.parent.getText())
    n.forEachChild(visit)
  }
  for (const root of roots) visit(root)
}

// The classifier supplies the evidence and class. Between its call and the
// copy into a session, every use must be a truth check or a direct read.
// Scan the whole loop so a closure cannot hide a write or leak an alias.
function classifierInput(events, prefix, event, channel, row, keyCall) {
  const social = prefix === 'socialReferral'
  const source = events.statement.statements.find(s => ts.isVariableStatement(s)
    && s.declarationList.declarations[0].name.text === prefix)
  const [, result] = declaration(source)
  assert.ok(source.getStart() < channel.getStart())
  const classifier = social ? 'classifySocialReferral' : 'classifyAiReferral'
  if (social) assert.ok(ts.isConditionalExpression(result) && result.whenFalse.kind === ts.SyntaxKind.NullKeyword)
  assert.equal(name(call(social ? result.whenTrue : result, classifier, 1)[0]), event)

  function allowed(n) {
    if (n === source.declarationList.declarations[0].name || n === channel.expression || n === keyCall.arguments[1]) return true
    const p = n.parent
    if (ts.isPrefixUnaryExpression(p) && p.operator === ts.SyntaxKind.ExclamationToken) return true
    if (ts.isSpreadAssignment(p)) return social && p.parent === row
    if (ts.isShorthandPropertyAssignment(p)) {
      const push = p.parent.parent
      return !social && !p.objectAssignmentInitializer && ts.isCallExpression(push)
        && ts.isExpressionStatement(push.parent) && push.parent.parent === events.statement
        && push.getStart() > channel.getStart() && method(push, 'samples', 'push', 1)[0] === p.parent
    }
    if (!ts.isPropertyAccessExpression(p) || p.expression !== n || p.questionDotToken) return false
    const use = p.parent
    if (ts.isCallExpression(use)) {
      return name(p.name) === 'evidenceType' && call(use, 'resolveAiReferralLandingPath', 2)[1] === p
    }
    if (ts.isPropertyAssignment(use)) return use.parent === row && use.initializer === p
    return social && name(p.name) === 'platform' && ts.isBinaryExpression(use) && use.operatorToken.getText() === '??'
      && use.right === p && ts.isPropertyAssignment(use.parent) && use.parent.parent === row
  }
  function visit(n) {
    if (ts.isIdentifier(n) && n.text === prefix) assert.ok(allowed(n), n.parent.getText())
    n.forEachChild(visit)
  }
  visit(events)
}

// Tie both map updates to the proven merge. Admission, windowing and
// identity deliberately remain separate from the per-session invariant.
function sessionWrites(events, prefix, otherExpressions) {
  const social = prefix === 'socialReferral'
  const event = name(events.initializer.declarations[0].name)
  const channel = events.statement.statements.find(s => ts.isIfStatement(s) && ts.isIdentifier(s.expression) && name(s.expression) === prefix)
  const outer = channel.thenStatement.statements
  const gate = outer.at(-1)
  assert.ok(ts.isIfStatement(gate) && !gate.elseStatement)
  const inner = gate.thenStatement.statements
  assert.equal(inner.length, social ? 3 : 4)
  const [candidate, row] = declaration(social ? outer.at(-3) : inner[0])
  assert.ok(ts.isObjectLiteralExpression(row))
  const projected = new Map()
  for (const field of row.properties) {
    if (ts.isSpreadAssignment(field)) {
      assert.ok(social && name(field.expression) === prefix)
      for (const k of ['trafficClass', 'evidenceType']) projected.set(k, prefix + '.' + k)
    } else {
      projected.set(name(field.name), (field.initializer ?? field.name).getText())
    }
  }
  assert.equal(projected.get('status'), event + '.status')
  for (const k of ['trafficClass', 'evidenceType']) assert.equal(projected.get(k), prefix + '.' + k)
  const protectedNames = new Set([prefix + 'Sessions', prefix + 'Buckets', prefix + 'PaidSessions', prefix + 'OrganicSessions'])
  const allowed = new Set()
  if (social) {
    const raw = outer.at(-2).expression
    assert.ok(ts.isBinaryExpression(raw) && raw.operatorToken.getText() === '+=' && read(raw.right, {}) === '1')
    assert.ok(ts.isPropertyAccessExpression(raw.left) && name(raw.left.name) === 'rawHits')
    assert.equal(name(call(raw.left.expression, 'socialBucket', 1)[0]), candidate)
    protectedNames.add('socialBucket')
    allowed.add(raw.left.expression.getStart())
  }
  const [index, lookup, update] = inner.slice(-3)
  const [key, make] = declaration(index)
  assert.deepEqual(call(make, prefix + 'SessionKey', 4).map(name).slice(0, 2), [event, prefix])
  classifierInput(events, prefix, event, channel, row, make)
  const map = prefix + 'Sessions'
  const [prior, get] = declaration(lookup)
  assert.equal(name(method(get, map, 'get', 1)[0]), key)
  assert.ok(ts.isExpressionStatement(update))
  const [put, value] = method(update.expression, map, 'set', 2)
  assert.equal(name(put), key)
  assert.ok(ts.isConditionalExpression(value) && name(value.condition) === prior)
  assert.equal(name(value.whenFalse), candidate)
  assert.deepEqual(call(value.whenTrue, 'mergeReferralSession', 2).map(name), [prior, candidate])

  allowed.add(get.getStart())
  allowed.add(update.expression.getStart())
  restrictUses([events, ...otherExpressions], protectedNames, allowed)
}

function model() {
  for (const { tree } of proofSources([{ file }])) {
    imported(tree, '@canonry/canonry-contracts', 'AiReferralTrafficClasses', 'isLocationRedirectStatus')
    imported(tree, './classifier.js', 'classifyAiReferral', 'classifySocialReferral')
    assert.deepEqual(AiReferralTrafficClasses, { paid: 'paid', organic: 'organic' })
    const sites = []
    const bindings = declarations(tree)
    for (const id of ['Map', 'JSON']) assert.ok(!bindings.has(id), id)
    assert.equal(bindings.get('socialBucket'), 1)
    function fn(id, arity) {
      assert.equal(bindings.get(id), 1, id)
      const n = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === id)
      assert.ok(!n.asteriskToken && !n.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
      assert.equal(n.parameters.length, arity)
      n.parameters.forEach((p, i) => assert.ok(!p.dotDotDotToken && (!p.initializer || id === 'buildTrafficProbeReport' && i === 1)))
      sites.push({ file, start: n.getStart() })
      return n
    }
    const claims = mergeClaims(fn)
    const body = [...fn('buildTrafficProbeReport', 2).body.statements]
    const [events, ai, social, end] = body.splice(-4)
    assert.ok([events, ai, social].every(s => ts.isForOfStatement(s) && ts.isBlock(s.statement)))
    const locals = new Map(body.map(stmt => {
      assert.ok(ts.isVariableStatement(stmt) && stmt.declarationList.declarations.length === 1)
      const [binding] = stmt.declarationList.declarations
      return [name(binding.name), binding.initializer]
    }))
    const helper = locals.get('socialBucket')
    socialBase(helper)
    sites.push({ file, start: helper.getStart() })
    const output = object(returned(end))
    const totals = object(output.get('totals'))
    const unrelated = [
      ...[...locals.values()].filter(n => n !== helper),
      ...[...output].filter(([k]) => !['totals', 'aiReferralEventsHourly', 'socialReferralEventsHourly'].includes(k)).map(([, n]) => n),
      ...[...totals].filter(([k]) => !k.endsWith('Sessions')).map(([, n]) => n),
    ]
    for (const [prefix, loop] of [['aiReferral', ai], ['socialReferral', social]]) {
      sessionWrites(events, prefix, unrelated)
      for (const suffix of ['Buckets', 'Sessions']) {
        const init = locals.get(prefix + suffix)
        assert.ok(ts.isNewExpression(init) && name(init.expression) === 'Map' && init.arguments.length === 0)
      }
      for (const suffix of ['PaidSessions', 'OrganicSessions']) assert.equal(read(locals.get(prefix + suffix), {}), '0')
      const sorted = output.get(prefix + 'EventsHourly')
      assert.ok(ts.isCallExpression(sorted) && ts.isPropertyAccessExpression(sorted.expression) && name(sorted.expression.name) === 'sort')
      assert.deepEqual(sorted.arguments.map(name), [prefix === 'aiReferral' ? 'sortReferralBuckets' : 'sortSocialReferralBuckets'])
      const array = sorted.expression.expression
      assert.ok(ts.isArrayLiteralExpression(array) && array.elements.length === 1 && ts.isSpreadElement(array.elements[0]))
      method(array.elements[0].expression, prefix + 'Buckets', 'values', 0)
      claims.push(...charge(loop, prefix, totals))
    }
    return { sites, claims }
  }
}

export const trafficRollupClaims = () => model().claims
export const trafficRollupSites = () => model().sites
