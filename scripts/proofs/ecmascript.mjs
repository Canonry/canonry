// Recheck numeric postconditions over the JS values of the same extracted
// bodies. Decisions accept every finite binary64 input. Where the contract
// uses integer identities, also prove every intermediate is exact in JS.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { acquireParser } from './sources.mjs'
import { fp } from './float.mjs'

const integral = new Set(`
  webflowWriteUnconfirmed vercelDeadlineCursor arrivalCoversStep standInCoversLanding
  amplitudeUnattributedCount serpReservationMicros labsReservationMicros customerCoverage
  calendarSpan boundedStars releaseMonths uncachedInputTokens batchRejection geminiWithoutSearchEvidence
  searchAnalyticsPage releasableBatchQuota batchPlacement nextBatchPollDelay batchDeadlineAction
  batchReadExpired gbpRetryExpired insightMagnitudeChanged livenessObservation sentimentClaimLimit
  sentimentBudgetRefusal aiReferralClassCounts advanceScheduleTime partialProviderRun nextGapStreak
  terminalGap pressureBand nextSentimentBoundary sentimentAttemptFits sentimentDispatchFits
  sentimentBackoffStreak seoRunCost seoBudgetFits citationGapBase trackedRunExpired rateBase
  runListLimit isNegativeReviewRating isRedirect moverOutranks sumInfraHits countsTotal citedBase isSuccessfulSetupRun urlVersionsFound
`.trim().split(/\s+/))

const integerLimits = new Map([
  ['serpReservationMicros', 2 ** 39],
  ['labsReservationMicros', 2 ** 46],
])

const not = x => x === 'true' ? 'false' : x === 'false' ? 'true' : '(not ' + x + ')'
const and = (...xs) => xs.includes('false') ? 'false' : join('and', xs.filter(x => x !== 'true'), 'true')
const or = (...xs) => xs.includes('true') ? 'true' : join('or', xs.filter(x => x !== 'false'), 'false')
const ite = (c, x, y) => c === 'true' || x === y ? x : c === 'false' ? y : '(ite ' + c + ' ' + x + ' ' + y + ')'
function join(op, xs, empty) {
  return xs.length > 1 ? '(' + op + ' ' + xs.join(' ') + ')' : xs[0] ?? empty
}
const scalar = (type, value, tag = '0') => ({ type, value, tag })
const defined = x => x.tag === '0' ? 'true' : '(= ' + x.tag + ' 0)'
const bool = value => scalar('boolean', value)

function select(c, a, b) {
  const type = a.type ?? b.type
  if (a.type && b.type) assert.equal(a.type, b.type)
  if (type === 'object') {
    assert.ok(a.type && b.type)
    assert.deepEqual([...a.value.keys()].sort(), [...b.value.keys()].sort())
    const entries = [...a.value].map(([k, v]) => [k, select(c, v, b.value.get(k))])
    return scalar(type, new Map(entries), ite(c, a.tag, b.tag))
  }
  return scalar(type, ite(c, a.value ?? b.value, b.value ?? a.value), ite(c, a.tag, b.tag))
}

const floating = new Map([
  ['<', 'fp.lt'], ['>', 'fp.gt'], ['<=', 'fp.leq'], ['>=', 'fp.geq'],
  ['+', 'fp.add RNE'], ['-', 'fp.sub RNE'], ['*', 'fp.mul RNE'],
])

function lower(tree, fn, interfaces, specs) {
  const name = fn.name.text
  const integers = integral.has(name)
  const limit = integerLimits.get(name) ?? 2 ** 49
  const variables = {}
  const domain = []
  const obligations = []
  const env = new Map()
  const num = n => {
    assert.ok(Number.isSafeInteger(n))
    return scalar('number', integers ? String(n) : fp(n))
  }
  function declare(type) {
    const id = 'x' + Object.keys(variables).length
    variables[id] = type
    return id
  }
  function input(field) {
    const types = field.type.getText(tree).split(/\s*\|\s*/)
    const base = types.filter(t => t !== 'undefined' && t !== 'null')
    assert.equal(base.length, 1)
    const [type] = base
    // 0 = present, 1 = null, 2 = omitted or explicitly undefined.
    let tag = '0'
    // TypeScript 7 stores the '?' on a property separately from a parameter.
    const optional = ts.isParameterDeclaration(field) ? field.questionToken : field.postfixToken
    assert.ok(!optional || optional.kind === ts.SyntaxKind.QuestionToken)
    if (optional || types.includes('undefined')) tag = ite(declare('Bool'), '2', tag)
    if (types.includes('null')) tag = ite(declare('Bool'), '1', tag)
    if (interfaces.has(type)) {
      const fields = interfaces.get(type).members.map(m => {
        assert.ok(ts.isPropertySignatureDeclaration(m) && ts.isIdentifier(m.name))
        return [m.name.text, input(m)]
      })
      assert.equal(new Map(fields).size, fields.length)
      return scalar('object', new Map(fields), tag)
    }
    if (type === 'number') {
      const x = declare(integers ? 'Int' : 'Float64')
      if (integers) {
        // Accommodate epoch milliseconds and large sums. Reserve space
        // for the largest multipliers in cost and calendar calculations.
        domain.push(`(<= (- ${limit}) ${x} ${limit})`)
      } else domain.push(`(not (or (fp.isInfinite ${x}) (fp.isNaN ${x})))`)
      return scalar(type, x, tag)
    }
    assert.ok(['string', 'boolean'].includes(type), type)
    return scalar(type, declare(type === 'string' ? 'String' : 'Bool'), tag)
  }
  function bind(key, x) {
    assert.ok(!env.has(key) && !['Math', 'Set', 'undefined'].includes(key), key)
    env.set(key, x)
  }
  for (const param of fn.parameters) bind(param.name.text, input(param))
  const params = new Map(env)

  function equal(a, b) {
    if (!a.type || !b.type) return '(= ' + a.tag + ' ' + b.tag + ')'
    assert.equal(a.type, b.type)
    assert.notEqual(a.type, 'object')
    const eq = a.type === 'number' && !integers ? 'fp.eq' : '='
    return and(`(= ${a.tag} ${b.tag})`, or(not(defined(a)), `(${eq} ${a.value} ${b.value})`))
  }
  function truth(x) {
    if (x.type === 'object') return defined(x)
    if (x.type === 'string') return and(defined(x), '(distinct ' + x.value + ' "")')
    if (x.type === 'number') return and(defined(x), not(equal(x, num(0))), integers ? 'true' : '(not (fp.isNaN ' + x.value + '))')
    assert.equal(x.type, 'boolean')
    return and(defined(x), x.value)
  }
  // Check absence, object access and arithmetic bounds only along reachable
  // paths. A guard that stops protecting a use must fail the proof.
  let path = 'true'
  function check(condition) {
    if (condition !== 'true') obligations.push(or(not(path), condition))
  }
  function branch(condition, action) {
    const outer = path
    path = and(path, condition)
    const value = action()
    path = outer
    return value
  }
  function read(x, key) {
    assert.ok(x.type === 'object' && x.value.has(key), key)
    check(defined(x))
    return x.value.get(key)
  }
  function binary(op, a, b) {
    if (op === '===' || op === '!==') return bool(op === '===' ? equal(a, b) : not(equal(a, b)))
    assert.ok(floating.has(op), op)
    assert.equal(a.type, 'number')
    assert.equal(b.type, 'number')
    check(and(defined(a), defined(b)))
    const value = `(${integers ? op : floating.get(op)} ${a.value} ${b.value})`
    if (!['+', '-', '*'].includes(op)) return bool(value)
    if (integers) check(`(<= (- 9007199254740991) ${value} 9007199254740991)`)
    return scalar('number', value)
  }
  function contains(list, item) {
    assert.ok(ts.isArrayLiteralExpression(list) && list.elements.length)
    return bool(or(...list.elements.map(e => {
      assert.ok(ts.isStringLiteral(e) || ts.isNumericLiteral(e))
      return equal(expr(e), item)
    })))
  }

  let contract = false
  function expr(node) {
    if (ts.isParenthesizedExpression(node)) return expr(node.expression)
    if (ts.isNumericLiteral(node)) return num(Number(node.text))
    if (ts.isStringLiteral(node)) {
      assert.match(node.text, /^[\x20-\x7e]*$/)
      assert.doesNotMatch(node.text, /["\\]/)
      return scalar('string', JSON.stringify(node.text))
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return bool(node.getText(tree))
    if (node.kind === ts.SyntaxKind.NullKeyword) return scalar(null, null, '1')
    if (ts.isIdentifier(node)) {
      if (node.text === 'undefined') return scalar(null, null, '2')
      const bindings = contract ? params : env
      assert.ok(bindings.has(node.text), node.text)
      return bindings.get(node.text)
    }
    if (ts.isObjectLiteralExpression(node)) {
      const fields = new Map()
      for (const p of node.properties) {
        assert.ok(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer)
        assert.ok(ts.isIdentifier(p.name) && !fields.has(p.name.text) && p.name.text !== '__proto__')
        fields.set(p.name.text, expr(p.initializer ?? p.name))
      }
      return scalar('object', fields)
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) return read(expr(node.expression), node.name.text)
    if (ts.isPrefixUnaryExpression(node)) {
      if (node.operator === ts.SyntaxKind.ExclamationToken) return bool(not(truth(expr(node.operand))))
      if (node.operator === ts.SyntaxKind.MinusToken) return binary('-', num(0), expr(node.operand))
    }
    if (ts.isConditionalExpression(node)) {
      const c = truth(expr(node.condition))
      return select(c, branch(c, () => expr(node.whenTrue)), branch(not(c), () => expr(node.whenFalse)))
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.getText(tree)
      const a = expr(node.left)
      if (op === 'in' && contract) return contains(node.right, a)
      if (op === '&&' || op === '||' || op === '??') {
        const keep = op === '??' ? defined(a) : op === '||' ? truth(a) : not(truth(a))
        return select(keep, a, branch(not(keep), () => expr(node.right)))
      }
      return binary(op, a, expr(node.right))
    }
    if (ts.isCallExpression(node) && !node.questionDotToken && ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken) {
      const target = node.expression.expression
      const key = node.expression.name.text
      if (key === 'has' && ts.isNewExpression(target) && target.expression.getText(tree) === 'Set') {
        assert.equal(node.arguments.length, 1)
        assert.equal(target.arguments.length, 1)
        return contains(target.arguments[0], expr(node.arguments[0]))
      }
      assert.equal(target.getText(tree), 'Math')
      const args = node.arguments.map(expr)
      if (key === 'abs' && args.length === 1) {
        const x = args[0]
        return select(binary('<', x, num(0)).value, binary('-', num(0), x), x)
      }
      assert.ok(['min', 'max'].includes(key) && args.length >= 2)
      // min/max propagate NaN. A comparison alone would silently choose
      // the other operand. Zero sign is unobservable in this operator set.
      if (!integers) for (const arg of args) check('(not (fp.isNaN ' + arg.value + '))')
      return args.reduce((a, b) => select(binary(key === 'min' ? '<' : '>', a, b).value, a, b))
    }
    throw new Error('Unsupported expression ' + node.getText(tree))
  }

  function block([stmt, ...rest]) {
    assert.ok(stmt, 'No return')
    if (ts.isReturnStatement(stmt)) {
      assert.equal(rest.length, 0)
      return expr(stmt.expression)
    }
    if (ts.isIfStatement(stmt) && !stmt.elseStatement) {
      const c = truth(expr(stmt.expression))
      const then = stmt.thenStatement
      const returns = ts.isBlock(then) ? [...then.statements] : [then]
      assert.ok(returns.length === 1 && ts.isReturnStatement(returns[0]))
      const yes = branch(c, () => block(returns))
      const no = branch(not(c), () => block(rest))
      return select(c, yes, no)
    }
    assert.ok(ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Const), stmt.getText(tree))
    for (const d of stmt.declarationList.declarations) {
      const value = expr(d.initializer)
      if (ts.isIdentifier(d.name)) bind(d.name.text, value)
      else {
        assert.ok(ts.isObjectBindingPattern(d.name))
        for (const f of d.name.elements) {
          assert.ok(!f.propertyName && !f.dotDotDotToken && !f.initializer && ts.isIdentifier(f.name))
          bind(f.name.text, read(value, f.name.text))
        }
      }
    }
    return block(rest)
  }
  params.set('outcome', block([...fn.body.statements]))
  contract = true
  assert.ok(specs.length)
  for (const spec of specs) {
    const result = expr(spec)
    assert.equal(result.type, 'boolean')
    obligations.push(truth(result))
  }
  assert.ok(domain.length)
  return {
    name: 'js.' + name, variables, actual: or(not(and(...domain)), and(...obligations)), expected: 'true',
    model: integers ? 'integer ±2^' + Math.log2(limit) : 'finite binary64',
  }
}

function formula(spec) {
  const [left, right, ...rest] = spec.split('==>')
  assert.equal(rest.length, 0)
  return right ? '(!(' + left + ') || (' + right + '))' : '(' + left + ')'
}

export function scalarClaims(program, rules) {
  const specs = rules.map(r => '[' + r.ensures.map(formula).join(',') + ']').join(',\n')
  const { api, release } = acquireParser()
  let lease
  try {
    lease = api.createSourceFile('refinement.ts', program + '\nconst contracts = [' + specs + ']')
    const tree = lease.sourceFile
    const interfaces = new Map()
    const functions = new Map()
    for (const stmt of tree.statements) {
      if (ts.isInterfaceDeclaration(stmt)) {
        assert.ok(!interfaces.has(stmt.name.text), stmt.name.text)
        interfaces.set(stmt.name.text, stmt)
      }
      if (ts.isFunctionDeclaration(stmt)) functions.set(stmt.name.text, stmt)
    }
    const rows = tree.statements.at(-1).declarationList.declarations[0].initializer.elements
    assert.equal(rows.length, rules.length)
    const claims = []
    for (const [i, rule] of rules.entries()) {
      const name = rule.id ?? rule.name
      const fn = functions.get(name)
      assert.ok(fn, name)
      // Derived SQL predicates have database semantics. A map with numeric
      // values but no scalar reads has no numeric parameter to refine.
      if (rule.derive) continue
      const numeric = fn.parameters.some(p => p.type.getText(tree).split(/\s*\|\s*/).some(t =>
        t === 'number' || interfaces.get(t)?.members.some(field => /\bnumber\b/.test(field.type.getText(tree)))))
      if (!numeric) continue
      assert.equal(rows[i].elements.length, rule.ensures.length)
      try {
        claims.push({ rule, ...lower(tree, fn, interfaces, rows[i].elements) })
      } catch (cause) {
        throw new Error('Cannot refine ' + name, { cause })
      }
    }
    const checked = new Set(claims.map(c => c.name.slice(3)))
    for (const name of integral) assert.ok(checked.has(name), 'Missing integer refinement ' + name)
    return claims
  } finally {
    lease?.dispose()
    release()
  }
}
