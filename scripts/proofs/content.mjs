// Lower the content scorer, including the private component calls and each
// conditional append to drivers. Treat Math.log and presentation primitives
// as arbitrary fixed functions. Check their operands and all intervening
// binary64 operations. No assumptions about the precision of libm.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { ContentActions } from '../../packages/contracts/src/content.ts'
import { clamp01, formatPercent } from '../../packages/contracts/src/index.ts'
import { clamp01 as clamp } from '../../packages/contracts/src/ratio-unit.ts'
import { formatPercent as percent } from '../../packages/contracts/src/formatting.ts'
import { fp, translateFloats } from './float.mjs'
import { proofSources } from './sources.mjs'
import { declaration, method, name as id } from './syntax.mjs'

const scorer = 'packages/intelligence/src/content-scorer.ts'
const targets = 'packages/intelligence/src/content-targets.ts'
export const contentRules = [
  ...['scoreContentTarget', 'computeDemandComponent', 'computeCompetitorComponent', 'formatImpressions', 'buildDrivers']
    .map(name => ({ file: scorer, name })),
  { file: targets, name: 'computeAiReferralFactor' },
]

const zero = fp(0)
const one = fp(1)
const value = (kind, term) => ({ kind, term })
const num = term => value('number', term)
const bool = term => value('boolean', term)
const str = term => value('string', term)
const literal = text => {
  assert.match(text, /^[\x20-\x7e]*$/)
  assert.doesNotMatch(text, /["\\]/)
  return str(JSON.stringify(text))
}
const and = (a, b) => a === 'true' ? b : `(and ${a} ${b})`
function term(x, kind = 'number') {
  assert.equal(x.kind, kind)
  return x.term
}
function truth(x) {
  if (x.kind === 'action') return String(Boolean(x.key))
  return term(x, 'boolean')
}
function stringOf(x) {
  assert.ok(!x.nullable)
  if (x.kind === 'number') return `(jsString ${x.term})`
  return term(x, 'string')
}
function choose(condition, yes, no) {
  assert.ok(['number', 'boolean', 'string'].includes(yes.kind) && !yes.nullable && !no.nullable)
  return value(yes.kind, `(ite ${condition} ${yes.term} ${term(no, yes.kind)})`)
}

const operators = new Map([
  ['>', 'fp.gt'], ['>=', 'fp.geq'], ['<', 'fp.lt'], ['<=', 'fp.leq'],
  ['+', 'fp.add RNE'], ['-', 'fp.sub RNE'], ['*', 'fp.mul RNE'], ['/', 'divide'],
])
function binary(op, a, b) {
  if (op === '&&' || op === '||') return bool(`(${op === '&&' ? 'and' : 'or'} ${truth(a)} ${truth(b)})`)
  if (op === '===' || op === '!==') {
    let eq
    if (b === null) {
      assert.ok(a.nullable)
      eq = '(not ranked)'
    } else if (a.kind === 'action') {
      eq = a.key === null ? 'false' : `(= ${literal(a.key).term} ${term(b, 'string')})`
    } else {
      assert.ok(!a.nullable && !b.nullable)
      eq = `(fp.eq ${term(a)} ${term(b)})`
    }
    return bool(op === '===' ? eq : `(not ${eq})`)
  }
  assert.ok(operators.has(op), op)
  const result = `(${operators.get(op)} ${term(a)} ${term(b)})`
  return op.startsWith('<') || op.startsWith('>') ? bool(result) : { ...num(result), op, a, b }
}

function record(node, expr) {
  const fields = new Map()
  for (const p of node.properties) {
    assert.ok(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer)
    const key = ts.isStringLiteral(p.name) ? p.name.text : id(p.name)
    assert.ok(!fields.has(key) && key !== '__proto__')
    fields.set(key, expr(p.initializer ?? p.name))
  }
  return fields
}

function read(scope, key) {
  assert.ok(scope instanceof Map && scope.has(key), key)
  return scope.get(key)
}

function bind(scope, key, x) {
  assert.ok(!scope.has(key), 'Shadowed scorer binding ' + key)
  scope.set(key, x)
}

function closure(fn, module) {
  assert.ok(fn.body && !fn.asteriskToken && !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
  return (...args) => {
    assert.equal(fn.parameters.length, args.length)
    const initial = new Map(module)
    fn.parameters.forEach((p, i) => {
      assert.ok(!p.dotDotDotToken && !p.questionToken && !p.initializer)
      bind(initial, id(p.name), args[i])
    })
    function block(statements, outer, path) {
      const scope = new Map(outer)
      function expr(node) {
        assert.ok(!node.questionDotToken)
        if (ts.isIdentifier(node)) return read(scope, node.text)
        if (ts.isNumericLiteral(node)) return num(fp(Number(node.text)))
        if (ts.isStringLiteral(node)) return literal(node.text)
        if (node.kind === ts.SyntaxKind.NullKeyword) return null
        if (ts.isObjectLiteralExpression(node)) return record(node, expr)
        if (ts.isArrayLiteralExpression(node) && !node.elements.length) return []
        if (ts.isPropertyAccessExpression(node)) return read(expr(node.expression), id(node.name))
        if (ts.isElementAccessExpression(node)) {
          const index = expr(node.argumentExpression)
          assert.equal(index.kind, 'action')
          return read(expr(node.expression), index.key)
        }
        if (ts.isCallExpression(node)) return expr(node.expression)(...node.arguments.map(expr))
        if (ts.isParenthesizedExpression(node)) return expr(node.expression)
        if (ts.isConditionalExpression(node)) {
          const c = truth(expr(node.condition))
          if (c === 'true' || c === 'false') return expr(c === 'true' ? node.whenTrue : node.whenFalse)
          return choose(c, expr(node.whenTrue), expr(node.whenFalse))
        }
        if (ts.isBinaryExpression(node)) return binary(node.operatorToken.getText(), expr(node.left), expr(node.right))
        if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
          return bool(`(not ${truth(expr(node.operand))})`)
        }
        if (ts.isTemplateExpression(node)) {
          const parts = [literal(node.head.text).term]
          for (const span of node.templateSpans) parts.push(stringOf(expr(span.expression)), literal(span.literal.text).term)
          return str('(str.++ ' + parts.join(' ') + ')')
        }
        throw new Error('Unsupported score expression ' + node.getText())
      }
      for (const [i, stmt] of statements.entries()) {
        if (ts.isReturnStatement(stmt)) {
          assert.equal(i + 1, statements.length)
          return expr(stmt.expression)
        }
        if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Const)) {
          for (const decl of stmt.declarationList.declarations) bind(scope, id(decl.name), expr(decl.initializer))
          continue
        }
        if (ts.isIfStatement(stmt)) {
          const condition = truth(expr(stmt.expression))
          const arm = s => ts.isBlock(s) ? [...s.statements] : [s]
          const yes = arm(stmt.thenStatement)
          if (yes.length === 1 && ts.isReturnStatement(yes[0])) {
            assert.ok(!stmt.elseStatement)
            return choose(condition, expr(yes[0].expression), block(statements.slice(i + 1), scope, path))
          }
          // The only non-returning branches in the scorer are conditional
          // appends. Accumulate their guards in execution order.
          assert.equal(fn.name.text, 'buildDrivers')
          assert.equal(block(yes, scope, and(path, condition)), undefined)
          if (stmt.elseStatement) assert.equal(block(arm(stmt.elseStatement), scope, and(path, '(not ' + condition + ')')), undefined)
          continue
        }
        assert.ok(ts.isExpressionStatement(stmt) && fn.name.text === 'buildDrivers', stmt.getText())
        const call = stmt.expression
        assert.ok(ts.isCallExpression(call) && !call.questionDotToken && call.arguments.length === 1)
        const member = call.expression
        assert.ok(ts.isPropertyAccessExpression(member) && !member.questionDotToken && id(member.name) === 'push')
        const array = expr(member.expression)
        assert.ok(Array.isArray(array))
        array.push([path, term(expr(call.arguments[0]), 'string')])
      }
    }
    return block([...fn.body.statements], initial, 'true')
  }
}

// For the supported Math.max calls the second argument is +0. For Math.min it
// is strictly positive. Ties can therefore select the constant even for -0.
function extremum(max) {
  return (...args) => {
    assert.equal(args.length, 2)
    const [a, b] = args.map(x => term(x))
    assert.ok(max ? b === zero : [fp(0.5), one].includes(b))
    return num(`(ite (or (fp.isNaN ${a}) (${max ? 'fp.gt' : 'fp.lt'} ${a} ${b})) ${a} ${b})`)
  }
}

function unary(f) {
  return (...args) => {
    assert.equal(args.length, 1)
    return f(term(args[0]))
  }
}

function single(items, key) {
  assert.equal(items.length, 1, key)
  return items[0]
}

function compile(tree, file, clampExpression, used) {
  const math = new Map([
    ['round', unary(n => num(`(jsRound ${n})`))], ['log', unary(n => num(`(jsLog ${n})`))],
    ['max', extremum(true)], ['min', extremum(false)],
  ])
  const scope = new Map([['Math', math], ['String', unary(n => str(`(jsString ${n})`))]])
  for (const s of tree.statements) {
    if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) continue
    if (ts.isFunctionDeclaration(s)) {
      const key = id(s.name)
      if (file === scorer || key === 'computeAiReferralFactor') {
        const run = closure(s, scope)
        bind(scope, key, (...args) => {
          used.add(key)
          return run(...args)
        })
      } else assert.ok(!scope.has(key) && key !== 'Set')
      continue
    }
    if (ts.isImportDeclaration(s)) {
      const clause = s.importClause
      assert.ok(!clause.name && ts.isNamedImports(clause.namedBindings))
      for (const item of clause.namedBindings.elements) {
        const key = id(item.name)
        assert.ok(!scope.has(key), key)
        if (file !== scorer) {
          assert.notEqual(key, 'Set')
          continue
        }
        assert.equal(s.moduleSpecifier.text, '@canonry/canonry-contracts')
        assert.ok(!item.propertyName)
        if (clause.isTypeOnly || item.isTypeOnly) continue
        assert.ok(['clamp01', 'formatPercent'].includes(key))
        bind(scope, key, key === 'clamp01'
          ? unary(n => num(`(let ((value ${n})) ${clampExpression})`))
          : unary(n => str(`(percentLabel ${n})`)))
      }
      continue
    }
    assert.ok(ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Const))
    for (const d of s.declarationList.declarations) {
      const key = id(d.name)
      assert.ok(!scope.has(key))
      if (file !== scorer) {
        assert.notEqual(key, 'Set')
        continue
      }
      assert.equal(key, 'SEVERITY_BY_ACTION')
      assert.ok(ts.isObjectLiteralExpression(d.initializer))
      const table = record(d.initializer, n => {
        assert.ok(ts.isNumericLiteral(n))
        return num(fp(Number(n.text)))
      })
      assert.deepEqual(new Set(table.keys()), new Set(Object.values(ContentActions)))
      bind(scope, key, table)
    }
  }
  return scope
}

const weights = new Map([['create', 1], ['add-schema', 0.7], ['expand', 0.6], ['refresh', 0.4], [null, 0]])
const columns = [
  'gscImpressions', 'aiReferralFactor', 'competitorCount', 'citedCompetitorCount', 'recentMissRate', 'citationCount', 'ourCitedRate',
]

function checkInput(tree) {
  const fn = single(tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name.text === 'scoreContentTarget'), 'scorer')
  assert.equal(single(fn.parameters, 'scorer input').type.getText(tree), 'ScorerInput')
  const type = single(tree.statements.filter(s => ts.isInterfaceDeclaration(s) && s.name.text === 'ScorerInput'), 'ScorerInput')
  assert.ok(!type.heritageClauses && !type.typeParameters)
  const fields = type.members.map(m => {
    assert.ok(ts.isPropertySignatureDeclaration(m) && !m.postfixToken)
    return [id(m.name), m.type.getText(tree)]
  })
  assert.equal(fields.length, new Map(fields).size)
  assert.deepEqual(Object.fromEntries(fields), {
    ...Object.fromEntries(columns.map(k => [k, 'number'])),
    hasPage: 'boolean', action: 'ContentAction | null', position: 'number | null',
  })
  assert.deepEqual(new Set([...Object.values(ContentActions), null]), new Set(weights.keys()))
}

const numberVars = (...keys) => Object.fromEntries(keys.map(k => [k, 'Float64']))
const scorerVars = { ...numberVars(...columns, 'position'), ranked: 'Bool', hasPage: 'Bool' }
const misses = `(ite (fp.gt recentMissRate ${one}) ${one} (ite (fp.lt recentMissRate ${zero}) ${zero} recentMissRate))`
const discount = `(ite (fp.geq ourCitedRate ${one}) ${zero}
    (ite (fp.leq ourCitedRate ${zero}) ${one} (fp.sub RNE ${one} ourCitedRate)))`
const offset = x => `(ite (fp.leq ${x} ${zero}) ${zero} ${x})`
const demand = `(fp.mul RNE (jsLog (fp.add RNE ${offset('gscImpressions')} ${one}))
    (fp.add RNE ${one} ${offset('aiReferralFactor')}))`
const pressure = `(ite (fp.leq competitorCount ${zero}) ${zero}
    (fp.mul RNE (fp.mul RNE (jsLog (fp.add RNE competitorCount ${one})) ${misses})
      (ite (fp.leq citationCount ${zero}) ${zero} citationCount)))`
const source = `(ite (fp.gt competitorCount ${zero})
    (ite (fp.gt gscImpressions ${zero}) "both" "competitor-evidence") "gsc")`
const impressions = `(ite (or (fp.lt gscImpressions ${fp(1000)}) (fp.isNaN gscImpressions))
    (jsString gscImpressions) (str.++ (jsString (divide (jsRound (divide gscImpressions ${fp(100)})) ${fp(10)})) "k"))`

function driverPolicy(action) {
  const count = (n, evidence) => `(str.++ (jsString ${n}) (ite (fp.eq ${n} ${one}) " competitor" " competitors") " ${evidence}")`
  const extra = '(fp.sub RNE competitorCount citedCompetitorCount)'
  const rank = '(jsString (jsRound position))'
  return [
    ['cited rivals', `(fp.lt ${zero} citedCompetitorCount)`, count('citedCompetitorCount', 'cited')],
    ['mention-only rivals', '(fp.gt competitorCount citedCompetitorCount)', count(extra, 'mentioned only')],
    ['GSC volume', `(fp.lt ${zero} gscImpressions)`, `(str.++ ${impressions} " GSC impressions")`],
    ['miss threshold', `(and (fp.gt competitorCount ${zero}) (fp.leq ${fp(0.5)} recentMissRate))`,
      `(str.++ "missed in " (percentLabel ${misses}) " of measured answers")`],
    ['missing page', action === 'create' ? '(not hasPage)' : 'false', '"no existing page"'],
    ['weak position', `(and ranked (fp.lt ${fp(30)} position))`, `(str.++ "page ranks #" ${rank} " (effectively invisible)")`],
    ['middle position', `(and ranked (fp.lt ${fp(10)} position) (fp.leq position ${fp(30)}))`, `(str.++ "page ranks #" ${rank})`],
    ['schema', String(action === 'add-schema'), '"cited by LLMs but lacks structured data"'],
  ]
}

// Follow the operation graph, independent of local names or which side
// of a commutative operator holds the discount. Do not reassociate: the
// first rounding is on the sum and the second is on the absent share.
function otherOperand(result, op, known) {
  assert.equal(result.op, op)
  if (term(result.a) === term(known)) return result.b
  assert.equal(term(result.b), term(known))
  return result.a
}

function weighting(result, parts, action, weight, check) {
  const severity = read(parts, 'gapSeverity')
  assert.equal(term(severity), fp(weight), 'Action weight for ' + action)
  const score = read(result, 'score')
  const net = otherOperand(score, '*', severity)
  const sum = otherOperand(net, '*', read(parts, 'absence'))
  const competitor = otherOperand(sum, '+', read(parts, 'demand'))
  assert.equal(term(competitor), term(read(parts, 'competitor')))

  // Generalize the validated subtotal to every finite value. Rounding
  // subnormals can leave a discounted amount unchanged, but the normal
  // range must strictly decrease for each intermediate weight.
  const scaled = term(binary(score.op, num('net'), severity))
  const effect = weight === 0 ? '(fp.isZero score)' : weight === 1 ? '(= net score)'
    : '(=> (fp.isNormal net) (fp.lt (fp.abs score) (fp.abs net)))'
  check('weighting ' + action, numberVars('net'),
    `(let ((score ${scaled}))
      (=> (and (not (fp.isNaN net)) (not (fp.isInfinite net)))
        (and (= (fp.isNegative score) (fp.isNegative net)) (fp.leq (fp.abs score) (fp.abs net)) ${effect})))`, 'true')
}

function scoreClaims(tree, scope, check) {
  checkInput(tree)
  check('volume formatting', numberVars('gscImpressions'),
    term(read(scope, 'formatImpressions')(num('gscImpressions')), 'string'), impressions)
  for (const [action, weight] of weights) {
    const input = new Map(columns.map(k => [k, num(k)]))
    input.set('hasPage', bool('hasPage'))
    input.set('action', { kind: 'action', key: action })
    input.set('position', { ...num(`(ite ranked position ${zero})`), nullable: true })

    const result = read(scope, 'scoreContentTarget')(input)
    const parts = read(result, 'scoreBreakdown')
    const part = key => term(read(parts, key))
    const verify = (label, actual, expected) => check(label + ' (' + action + ')', scorerVars, actual, expected)
    verify('demand', part('demand'), demand)
    verify('competitive pressure', part('competitor'), pressure)
    verify('absence', part('absence'), discount)
    weighting(result, parts, action, weight, check)
    verify('demand attribution', term(read(result, 'demandSource'), 'string'), source)

    const events = read(result, 'drivers')
    const policy = driverPolicy(action)
    assert.equal(events.length, policy.length)
    for (const [i, [name, guard, expected]] of policy.entries()) {
      const [path, message] = events[i]
      verify(name, `(and (= ${path} ${guard}) (=> ${guard} (= ${message} ${expected})))`, 'true')
    }
  }
}

function referralClaims(scope, check) {
  const variables = numberVars('sessions', 'rivals')
  const actual = term(read(scope, 'computeAiReferralFactor')(num('sessions'), num('rivals')))
  // The baseline saturates at half the reference traffic. The maximum
  // boost is 60%, even if all competitors qualify.
  check('referral bonus', variables, actual,
    `(let ((rate (divide sessions ${fp(1000)})) (bonus (fp.gt rivals ${zero})))
      (ite (fp.leq sessions ${zero}) ${zero}
        (ite (fp.geq rate ${fp(0.5)}) (ite bonus ${fp(0.6)} ${fp(0.5)})
          (fp.add RNE rate (ite bonus ${fp(0.1)} ${zero})))))`)
}

function iteration(node) {
  assert.ok(ts.isForOfStatement(node) && !node.awaitModifier)
  assert.ok(ts.isVariableDeclarationList(node.initializer) && (node.initializer.flags & ts.NodeFlags.Const))
  const variable = single(node.initializer.declarations, 'loop binding')
  assert.ok(!variable.initializer)
  return id(variable.name)
}

// Only the input projection of a reached scoreContentTarget call is covered.
// Observe an arbitrary domain. A Set's size reads the membership predicate
// as it stands at that statement. A complete for-of of adds extends it by
// union. This proves the counted sets extensionally, including duplicates
// and overlap, without assuming that the two domain arrays are disjoint.
function projectionClaims(tree, check) {
  const source = single(tree.statements.filter(s => ts.isImportDeclaration(s) && !s.importClause.isTypeOnly
    && s.importClause.namedBindings.elements.some(i => !i.isTypeOnly && !i.propertyName && id(i.name) === 'scoreContentTarget')), 'scorer')
  assert.equal(source.moduleSpecifier.text, './content-scorer.js')
  const fn = single(tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name.text === 'buildContentTargetRows'), 'targets')
  const uses = []
  function visit(node) {
    if (ts.isIdentifier(node) && node.text === 'scoreContentTarget') uses.push(node)
    node.forEachChild(visit)
  }
  visit(fn)
  assert.ok(ts.isCallExpression(single(uses, 'direct scorer use').parent))
  const [rows, loop] = fn.body.statements
  const param = single(fn.parameters, 'targets input')
  assert.ok(!param.initializer && !param.dotDotDotToken)
  const [output, initial] = declaration(rows)
  assert.ok(ts.isArrayLiteralExpression(initial) && !initial.elements.length)
  const item = iteration(loop)
  assert.ok(ts.isBlock(loop.statement))

  const query = new Map([
    ['competitorCitedDomains', value('list', 'cited')], ['competitorMentionedDomains', value('list', 'mentioned')],
    ...['gscImpressions', 'recentMissRate', 'ourCitedRate', 'competitorCitationCount', 'ourCitedInLatestRun'].map(k => [k, k]),
  ])
  const page = new Map([['url', 'url'], ['position', 'position']])
  const input = new Map([
    ['candidateQueries', 'queries'], ['inventory', 'inventory'], ['totalAiReferralSessions', 'sessions'],
    ['wpSchemaAudit', new Map([['get', () => 'schema']])],
  ])
  const scope = new Map([
    ['Set', Set], ['hasTargetEvidence', () => 'eligible'], ['classifyContentAction', () => 'action'],
    ['resolveOurPage', (candidate, inventory) => {
      assert.equal(candidate, query)
      assert.equal(inventory, 'inventory')
      return page
    }],
    ['computeAiReferralFactor', (...args) => {
      assert.deepEqual(args, ['sessions', 'competitorCitationCount'])
      return 'aiReferralFactor'
    }],
    ['scoreContentTarget', (...args) => value('scoring', single(args, 'scorer arguments'))],
  ])

  function expr(node) {
    if (ts.isIdentifier(node)) return read(scope, node.text)
    if (node.kind === ts.SyntaxKind.NullKeyword) return null
    if (ts.isStringLiteral(node)) return literal(node.text)
    if (ts.isObjectLiteralExpression(node)) return record(node, expr)
    if (ts.isPropertyAccessExpression(node)) {
      const owner = expr(node.expression)
      const key = id(node.name)
      if (owner === page && key === 'source') {
        assert.ok(node.questionDotToken)
        return str('(ite pagePresent (ite fromGsc "gsc" "inventory") "")')
      }
      assert.ok(!node.questionDotToken)
      return read(owner, key)
    }
    if (ts.isNewExpression(node)) {
      assert.equal(expr(node.expression), Set)
      const members = term(expr(single(node.arguments, 'Set source')), 'list')
      return new Map([['size', value('members', members)]])
    }
    if (ts.isCallExpression(node) && !node.questionDotToken) return expr(node.expression)(...node.arguments.map(expr))
    if (ts.isBinaryExpression(node)) {
      const a = expr(node.left)
      const b = expr(node.right)
      const op = node.operatorToken.getText()
      if (a === 'schema' && op === '??' && b === null) return a
      if (a === page && b === null && op === '!==') return bool('pagePresent')
      assert.equal(op, '===')
      return bool(`(= ${term(a, 'string')} ${term(b, 'string')})`)
    }
    if (ts.isConditionalExpression(node)) {
      const guard = expr(node.condition)
      const yes = expr(node.whenTrue)
      assert.equal(expr(node.whenFalse), null)
      if (guard === page && yes === 'schema') return 'schema'
      assert.equal(yes, 'position')
      return value('rankPresent', truth(guard))
    }
    throw new Error('Unsupported scorer projection ' + node.getText())
  }

  bind(scope, id(param.name), input)
  bind(scope, output, 'rows')
  assert.equal(expr(loop.expression), 'queries')
  bind(scope, item, query)
  let fields
  for (const stmt of loop.statement.statements) {
    if (ts.isForOfStatement(stmt)) {
      const domain = iteration(stmt)
      assert.ok(!scope.has(domain) && ts.isExpressionStatement(stmt.statement))
      const call = stmt.statement.expression
      assert.ok(ts.isCallExpression(call) && !call.questionDotToken && ts.isPropertyAccessExpression(call.expression))
      const receiver = id(call.expression.expression)
      const [arg] = method(call, receiver, 'add', 1)
      assert.equal(id(arg), domain)
      const set = read(scope, receiver)
      const previous = term(read(set, 'size'), 'members')
      const more = term(expr(stmt.expression), 'list')
      set.set('size', value('members', `(or ${previous} ${more})`))
    } else if (ts.isIfStatement(stmt)) {
      assert.ok(!stmt.elseStatement && ts.isContinueStatement(stmt.thenStatement) && !stmt.thenStatement.label)
      assert.ok(ts.isPrefixUnaryExpression(stmt.expression) && stmt.expression.operator === ts.SyntaxKind.ExclamationToken)
      assert.ok(['action', 'eligible'].includes(expr(stmt.expression.operand)))
    } else {
      const [key, init] = declaration(stmt)
      const x = expr(init)
      bind(scope, key, x)
      if (x.kind === 'scoring') {
        fields = x.term
        break
      }
    }
  }
  const cited = term(read(fields, 'citedCompetitorCount'), 'members')
  const union = term(read(fields, 'competitorCount'), 'members')
  check('counted rival domains', { cited: 'Bool', mentioned: 'Bool' },
    `(and (=> ${cited} ${union}) (= ${union} (or mentioned cited))
      (= (and ${union} (not ${cited})) (and mentioned (not cited))))`, 'true')
  const hasPage = truth(read(fields, 'hasPage'))
  const rank = term(read(fields, 'position'), 'rankPresent')
  check('only GSC supplies a rank', { pagePresent: 'Bool', fromGsc: 'Bool' },
    `(and (=> ${rank} ${hasPage}) (= ${rank} (and fromGsc pagePresent))
      (= (and ${hasPage} (not ${rank})) (and pagePresent (not fromGsc))))`, 'true')
  for (const key of ['gscImpressions', 'recentMissRate', 'ourCitedRate', 'aiReferralFactor', 'action']) {
    assert.equal(read(fields, key), key)
  }
  assert.equal(read(fields, 'citationCount'), 'competitorCitationCount')
}

export function contentClaims() {
  assert.equal(clamp01, clamp)
  assert.equal(formatPercent, percent)
  const [clamping] = translateFloats([{ file: 'packages/contracts/src/ratio-unit.ts', name: 'clamp01' }])
  assert.deepEqual(clamping.variables, { value: 'Float64' })
  const claims = new Map()
  // Actions that produce the same symbolic obligation need just one solve.
  function check(name, variables, actual, expected) {
    const pair = JSON.stringify([variables, actual, expected])
    if (!claims.has(pair)) claims.set(pair, { name: 'content: ' + name, variables, actual, expected })
  }
  for (const { rule, tree } of proofSources([{ file: scorer }, { file: targets }])) {
    const used = new Set()
    const scope = compile(tree, rule.file, clamping.actual, used)
    if (rule.file === scorer) scoreClaims(tree, scope, check)
    else {
      referralClaims(scope, check)
      projectionClaims(tree, check)
    }
    for (const { file, name } of contentRules) if (file === rule.file) assert.ok(used.has(name), name)
  }
  return [...claims.values()]
}
