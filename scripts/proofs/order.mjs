// Interpret the comparator factory, its closures and the callbacks handed to
// sort. Compare their signs against independent lists of business keys. A
// missing metric has a separate key, so reversing a metric never moves nulls.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import * as ts from 'typescript/ast'
import { acquireParser } from './sources.mjs'
import * as seo from '../../packages/contracts/src/seo.ts'
import { compareText as publicText } from '../../packages/contracts/src/index.ts'
import { compareText as directText } from '../../packages/contracts/src/text-order.ts'

const contracts = 'packages/contracts/src/'
const research = contracts + 'seo-research-sort.ts'
const markets = contracts + 'seo-market-rankings.ts'
const route = 'packages/api-routes/src/seo.ts'
const trends = 'packages/api-routes/src/seo-trends.ts'
const adapter = 'packages/integration-dataforseo/src/normalize.ts'
const text = contracts + 'text-order.ts'

const policies = [
  {
    name: 'compareSeoCompetitorsBy', sorts: 'SeoCompetitorSorts', schema: seo.seoCompetitorSchema,
    columns: { domain: '~domain', shared: 'sharedKeywords', position: 'averagePosition', traffic: 'estimatedOrganicTraffic' },
    ties: ['target.value', 'domain'],
  },
  {
    name: 'compareSeoKeywordGapsBy', sorts: 'SeoKeywordGapSorts', schema: seo.seoKeywordGapSchema,
    columns: { keyword: '~keyword', kind: '~kind', 'target-rank': 'targetRankOrganic', 'competitor-rank': 'competitorRankOrganic', 'rank-gap': 'rankGap', volume: 'searchVolume' },
    ties: ['target.value', 'competitor.value', 'keyword'],
  },
  {
    name: 'compareSeoRankedKeywordsBy', sorts: 'SeoRankedKeywordSorts', schema: seo.seoRankedKeywordSchema,
    columns: { keyword: '~keyword', rank: 'rankOrganic', volume: 'searchVolume', traffic: 'estimatedTraffic', difficulty: 'keywordDifficulty' },
    ties: ['target.value', 'keyword', '?url'],
  },
]
const market = ['?regionLabel', 'marketLabel', 'searchText', 'queryText']
const query = ['~queryText', ...market]
const outcomes = ['page-1', 'ranks-11-20', 'ranks-21-plus', 'partly-checked', 'not-ranked', 'failed', 'cancelled']
const rival = ['rankOrganic', 'domain']

export const orderRules = [
  { file: text, name: 'compareText' }, { file: route, name: 'compareMarketRankings' },
  ...['numberOrder', 'textOrder', ...policies.map(p => p.name), 'isBetterRepresentativeKeyword',
    'compareNullableAsc', 'compareNullableDesc', 'compareNullableText'].map(name => ({ file: research, name })),
  ...['compareMarketRankingsBy', 'tier', 'worst', 'bestCompetitorRank'].map(name => ({ file: markets, name })),
]

// Only the sign of x - y is observed. This bridge justifies replacing finite
// binary64 inputs by integer order ranks, including fractions and signed zero.
// The difference itself may overflow. Multiplication is limited to +/-1.
function subtraction() {
  const finite = v => `(not (or (fp.isInfinite ${v}) (fp.isNaN ${v})))`
  return {
    name: 'order: binary64 subtraction preserves order', variables: { x: 'Float64', y: 'Float64' },
    actual: `(=> (and ${finite('x')} ${finite('y')}) (let ((d (fp.sub RNE x y)))
      (and (= (fp.lt d (_ +zero 11 53)) (fp.lt x y)) (= (fp.gt d (_ +zero 11 53)) (fp.gt x y))
           (= (fp.isZero d) (fp.eq x y)))))`, expected: 'true',
  }
}

const value = (kind, term, none = 'false', valid = 'true') => ({ kind, term, none, valid })
const literal = n => value('literal', n < 0 ? `(- ${-n})` : String(n))
const both = (a, b) => a === 'true' ? b : b === 'true' ? a : `(and ${a} ${b})`
const choose = (c, a, b) => c === 'true' || a === b ? a : c === 'false' ? b : `(ite ${c} ${a} ${b})`
const missing = x => x === null ? 'true' : x.none
const measured = x => choose(x.none, '0', x.term)
const isResult = x => ['difference', 'literal'].includes(x.kind)

function branch(c, a, b) {
  assert.equal(c.kind, 'bool')
  assert.ok(a.kind === b.kind || (isResult(a) && isResult(b)))
  const kind = a.kind === b.kind ? a.kind : 'difference'
  return value(kind, choose(c.term, a.term, b.term), choose(c.term, a.none, b.none), both(c.valid, choose(c.term, a.valid, b.valid)))
}

function binary(op, a, b) {
  if (op === '??') {
    assert.ok(a.kind === 'text' && b === '')
    return value('text', measured(a), 'false', a.valid)
  }
  if (op === '===' || op === '!==') {
    let eq
    if (a === null || b === null) eq = missing(a ?? b)
    else {
      if (a.kind === 'difference' || b.kind === 'difference') {
        assert.ok((a.kind === 'literal' && a.term === '0') || (b.kind === 'literal' && b.term === '0'))
      }
      else assert.equal(a.kind, b.kind)
      eq = choose(a.none, b.none, `(and (not ${b.none}) (= ${a.term} ${b.term}))`)
    }
    return value('bool', op === '===' ? eq : `(not ${eq})`, 'false', both(a?.valid ?? 'true', b?.valid ?? 'true'))
  }
  if (op === '||' || op === '&&') {
    if (a.kind === 'bool') return op === '||' ? branch(a, a, b) : branch(a, b, a)
    assert.ok(op === '||' && isResult(a) && isResult(b))
    return branch(value('bool', `(= ${a.term} 0)`, 'false', a.valid), b, a)
  }
  const valid = both(a.valid, b.valid)
  if (op === '*') {
    assert.ok(a.kind === 'literal' && ['1', '(- 1)'].includes(a.term) && isResult(b))
    return value('difference', `(* ${a.term} ${b.term})`, 'false', valid)
  }
  if (op === '-') {
    assert.ok(a.kind === b.kind && ['number', 'literal'].includes(a.kind))
    return value('difference', `(- ${measured(a)} ${measured(b)})`, 'false', valid)
  }
  assert.ok(op === '<' || op === '>', op)
  if (a.kind === 'difference') assert.ok(b.kind === 'literal' && b.term === '0')
  else assert.ok(a.kind === b.kind && ['text', 'number', 'literal'].includes(a.kind))
  // A text comparison with null would coerce the other operand to Number.
  // Prove both operands are present on every path evaluating that comparison.
  const defined = a.kind === 'text' && (a.none !== 'false' || b.none !== 'false')
    ? both(valid, `(not (or ${a.none} ${b.none}))`) : valid
  return value('bool', `(${op} ${measured(a)} ${measured(b)})`, 'false', defined)
}

// Lexical closures fix the actual field projection, direction and identity
// function selected by each switch. Only reached enum labels can return.
function closure(fn, outer) {
  assert.ok(fn.body && !fn.asteriskToken && !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
  return (...args) => {
    assert.equal(fn.parameters.length, args.length)
    const scope = new Map(outer)
    function bind(name, item) {
      assert.ok(ts.isIdentifier(name) && !scope.has(name.text), 'Shadowed order binding ' + name.text)
      scope.set(name.text, item)
    }
    fn.parameters.forEach((param, i) => {
      assert.ok(!param.dotDotDotToken && !param.questionToken && !param.initializer)
      bind(param.name, args[i])
    })
    function expr(node) {
      assert.ok(!node.questionDotToken)
      if (ts.isIdentifier(node)) {
        assert.ok(scope.has(node.text), node.text)
        return scope.get(node.text)
      }
      if (ts.isNumericLiteral(node)) {
        const number = Number(node.text)
        assert.ok(Number.isInteger(number) && number <= 100)
        return literal(number)
      }
      if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) {
        assert.equal(node.operand.text, '1')
        return literal(-1)
      }
      if (node.kind === ts.SyntaxKind.NullKeyword) return null
      if (ts.isStringLiteral(node)) return node.text
      if (ts.isParenthesizedExpression(node)) return expr(node.expression)
      if (ts.isConditionalExpression(node)) return branch(expr(node.condition), expr(node.whenTrue), expr(node.whenFalse))
      if (ts.isBinaryExpression(node)) return binary(node.operatorToken.getText(), expr(node.left), expr(node.right))
      if (ts.isArrowFunction(node)) return closure(node, scope)
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const obj = expr(node.expression)
        const key = ts.isPropertyAccessExpression(node) ? node.name.text : expr(node.argumentExpression)
        assert.ok(typeof key === 'string' && Object.hasOwn(obj, key), key)
        return obj[key]
      }
      if (ts.isCallExpression(node)) {
        if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'toLowerCase') {
          const input = expr(node.expression.expression)
          assert.ok(!node.expression.questionDotToken && input.lower && !node.arguments.length && input.none === 'false')
          return value('text', input.lower)
        }
        return expr(node.expression)(...node.arguments.map(expr))
      }
      throw new Error('Unsupported comparator expression ' + node.getText())
    }
    function block(statements) {
      const [stmt, ...rest] = statements
      if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Const)) {
        for (const decl of stmt.declarationList.declarations) bind(decl.name, expr(decl.initializer))
        return block(rest)
      }
      if (ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isReturnStatement(stmt.thenStatement)) {
        return branch(expr(stmt.expression), expr(stmt.thenStatement.expression), block(rest))
      }
      assert.equal(rest.length, 0)
      if (ts.isSwitchStatement(stmt)) {
        const key = expr(stmt.expression)
        assert.equal(typeof key, 'string')
        let matched = false
        for (const clause of stmt.caseBlock.clauses) {
          assert.ok(ts.isCaseClause(clause), 'Missing comparator case for ' + key)
          matched ||= expr(clause.expression) === key
          if (matched && clause.statements.length) return block(clause.statements)
        }
      }
      assert.ok(ts.isReturnStatement(stmt))
      return expr(stmt.expression)
    }
    return ts.isBlock(fn.body) ? block(fn.body.statements) : expr(fn.body)
  }
}

function single(items, name) {
  assert.equal(items.length, 1, name)
  return items[0]
}

// Bind calls to the actual imports. Local arrows are ordinary lexical functions.
// For inline comparators, reject shadowing of helper names in the containing body.
function moduleOf(tree, imports = {}) {
  const scope = new Map()
  for (const [key, [path, binding]] of Object.entries(imports)) {
    const declaration = single(tree.statements.filter(s => ts.isImportDeclaration(s) && !s.importClause?.isTypeOnly
      && s.importClause?.namedBindings?.elements?.some(i => !i.propertyName && !i.isTypeOnly && i.name.text === key)), key)
    assert.equal(declaration.moduleSpecifier.text, path)
    scope.set(key, binding)
  }
  function owner(key) {
    return single(tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === key), key)
  }
  function define(name, arrow = false) {
    const fn = arrow ? single(tree.statements.filter(s => ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Const))
      .flatMap(s => [...s.declarationList.declarations]).filter(d => d.name.text === name), name).initializer : owner(name)
    assert.ok(!scope.has(name) && (!arrow || ts.isArrowFunction(fn)))
    scope.set(name, closure(fn, scope))
    return scope.get(name)
  }
  function inline(name) {
    const callbacks = []
    function visit(node) {
      if (node.name && ts.isIdentifier(node.name) && !ts.isPropertyAccessExpression(node)) {
        assert.ok(!scope.has(node.name.text), 'Shadowed comparator helper ' + node.name.text)
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'sort'
        && node.arguments.length && ts.isArrowFunction(node.arguments[0])) {
        assert.ok(!node.questionDotToken && !node.expression.questionDotToken && node.arguments.length === 1)
        callbacks.push(node.arguments[0])
      }
      node.forEachChild(visit)
    }
    visit(owner(name))
    return closure(single(callbacks, name), scope)
  }
  return { scope, owner, define, inline }
}

// Establish the seed and one arbitrary prefix extension of the rival minimum.
// A nonempty result must be a member and no larger than either candidate.
function minimum(mod) {
  const fn = mod.owner('bestCompetitorRank')
  assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
  const input = single(fn.parameters)
  assert.ok(ts.isIdentifier(input.name) && !input.initializer && !input.dotDotDotToken && !input.questionToken)
  const ret = single(fn.body.statements)
  assert.ok(ts.isReturnStatement(ret) && ts.isCallExpression(ret.expression))
  const call = ret.expression
  assert.ok(!call.questionDotToken && ts.isPropertyAccessExpression(call.expression) && !call.expression.questionDotToken)
  assert.equal(call.expression.name.text, 'reduce')
  assert.ok(ts.isIdentifier(call.expression.expression))
  assert.equal(call.expression.expression.text, input.name.text)
  const [step, seed] = call.arguments
  assert.ok(call.arguments.length === 2 && ts.isArrowFunction(step) && seed.kind === ts.SyntaxKind.NullKeyword)
  const next = closure(step, new Map())(value('number', 'prior', 'empty'), { rankOrganic: value('number', 'item') })
  assert.equal(next.kind, 'number')
  mod.scope.set('bestCompetitorRank', (...args) => {
    const rows = single(args)
    assert.equal(rows.minimum.kind, 'number')
    return rows.minimum
  })
  return {
    name: 'order: minimum rival rank', variables: { empty: 'Bool', prior: 'Int', item: 'Int' },
    actual: `(and ${next.valid} (not ${next.none}) (let ((m ${next.term}))
      (and (<= m item) (or empty (<= m prior)) (or (= m item) (and (not empty) (= m prior))))))`, expected: 'true',
  }
}

// Text observations are arbitrary order ranks under ECMAScript UTF-16
// comparison. Lowercased strings get independent ranks: every real folding
// is included, plus impossible combinations. The empty string has rank 0.
function row(schema, prefix, variables, outcome) {
  const fields = {}
  function symbol(name, type) {
    const key = prefix + '_' + name
    assert.ok(!Object.hasOwn(variables, key), key)
    variables[key] = type
    return key
  }
  for (const [key, field] of Object.entries(schema.shape)) {
    if (key === 'outcome' && outcome) {
      fields[key] = outcome
      continue
    }
    if (field.type === 'object') {
      fields[key] = row(field, prefix + '_' + key, variables)
      continue
    }
    if (key === 'competitors' && field.type === 'array') {
      fields[key] = { minimum: value('number', symbol('rival', 'Int'), symbol('noRival', 'Bool')) }
      continue
    }
    const nullable = field.type === 'nullable'
    const type = nullable ? field.unwrap().type : field.type
    if (!['string', 'enum', 'number'].includes(type)) continue
    const none = key === 'rankOrganic' && outcome ? String(outcomes.indexOf(outcome) >= 3)
      : nullable ? symbol(key + '_missing', 'Bool') : 'false'
    fields[key] = value(type === 'number' ? 'number' : 'text', symbol(key, 'Int'), none)
    if (type !== 'number') fields[key].lower = symbol(key + '_lower', 'Int')
  }
  return fields
}

// Independent tuple specification. '-' reverses a value, '~' folds case,
// '?' treats missing text as empty. All other missing values sort last.
function tuple(item, keys) {
  return keys.flatMap(key => {
    const direction = key.startsWith('-') ? -1 : 1
    const path = key.replace(/^-/, '')
    const field = path.replace(/^[~?]/, '').split('.').reduce((obj, part) => obj[part], item)
    const missingKey = field.none !== 'false' && !path.startsWith('?') ? [`(ite ${field.none} 1 0)`] : []
    const raw = path.startsWith('~') ? field.lower : field.term
    assert.ok(raw && field.none)
    const n = field.none === 'false' ? raw : `(ite ${field.none} 0 ${raw})`
    return [...missingKey, direction === 1 ? n : `(- ${n})`]
  })
}

function compare(name, schema, actual, keys, options = {}) {
  const variables = {}
  const [a, b] = ['a', 'b'].map((label, i) => row(schema, label, variables, options.pair?.[i]))
  const result = actual(a, b)
  const order = item => typeof keys === 'function' ? keys(item) : tuple(item, keys)
  const lhs = order(a)
  const rhs = order(b)
  assert.ok(lhs.length && lhs.length === rhs.length)
  const desired = lhs.reduceRight((rest, x, i) => `(ite (= ${x} ${rhs[i]}) ${rest} (ite (< ${x} ${rhs[i]}) (- 1) 1))`, '0')
  assert.ok(options.predicate ? result.kind === 'bool' : isResult(result), name)
  assert.equal(result.none, 'false')
  const equivalent = options.predicate ? `(= ${result.term} (< ${desired} 0))`
    : `(let ((cmp ${result.term})) (= (ite (< cmp 0) (- 1) (ite (> cmp 0) 1 0)) ${desired}))`
  const claim = both(result.valid, equivalent)
  // Unused schema columns do not need declarations or counterexample values.
  const used = new Set(claim.match(/\b[ab]_\w+/g))
  return { name: 'order: ' + name, variables: Object.fromEntries([...used].map(key => [key, variables[key]])), actual: claim, expected: 'true' }
}

function rankKeys(descending) {
  return item => {
    const bands = descending ? [2, 2, 2, 1, 0, 3, 4] : [0, 0, 0, 1, 2, 3, 4]
    const index = outcomes.indexOf(item.outcome)
    const useRival = ['not-ranked', 'partly-checked'].includes(item.outcome)
    const rank = tuple(item, [descending ? '-rankOrganic' : 'rankOrganic']).at(-1)
    return [String(bands[index]), rank, ...(useRival ? tuple(item, ['competitors.minimum']) : ['0', '0']), ...tuple(item, query)]
  }
}

function assemble(read) {
  const claims = [subtraction()]
  assert.equal(publicText, directText)
  const compareText = moduleOf(read(text)).define('compareText')
  const fromContracts = { compareText: ['@canonry/canonry-contracts', compareText] }
  const fromText = { compareText: ['./text-order.js', compareText] }
  const by = moduleOf(read(research), {
    ...fromText, ...Object.fromEntries(policies.map(({ sorts }) => [sorts, ['./seo.js', seo[sorts]]])),
  })
  for (const name of ['numberOrder', 'textOrder', 'compareNullableAsc', 'compareNullableDesc', 'compareNullableText']) by.define(name)
  for (const name of ['competitorIdentity', 'gapIdentity', 'rankedIdentity']) by.define(name, true)
  for (const { name, sorts, schema, columns, ties } of policies) {
    const factory = by.define(name)
    const variants = Object.keys(columns).flatMap(key => [key, '-' + key])
    assert.deepEqual(Object.values(seo[sorts]).sort(), variants.toSorted(), name)
    for (const sort of variants) {
      const key = (sort.startsWith('-') ? '-' : '') + columns[sort.replace(/^-/, '')]
      claims.push(compare(name + ' ' + sort, schema, factory(sort), [key, ...ties]))
    }
  }
  const ranking = moduleOf(read(markets), {
    ...fromText, compareNullableAsc: ['./seo-research-sort.js', by.scope.get('compareNullableAsc')],
    SeoMarketRankingSorts: ['./seo.js', seo.SeoMarketRankingSorts], SeoMarketRankingOutcomes: ['./seo.js', seo.SeoMarketRankingOutcomes],
  })
  claims.push(minimum(ranking))
  for (const name of ['tier', 'worst']) ranking.define(name)
  for (const name of ['byMarket', 'byQuery', 'unranked', 'rivalOrder']) ranking.define(name, true)
  const factory = ranking.define('compareMarketRankingsBy')
  assert.deepEqual(Object.values(seo.SeoMarketRankingSorts).sort(), ['-query', '-rank', 'market', 'query', 'rank'])
  assert.deepEqual(Object.values(seo.SeoMarketRankingOutcomes).sort(), outcomes.toSorted())
  const rows = seo.seoMarketRankingRowSchema
  for (const [sort, keys] of [['market', market], ['query', query], ['-query', query.map(k => '-' + k)]]) {
    claims.push(compare('markets ' + sort, rows, factory(sort), keys))
  }
  // The stored observation invariant is that a ranked outcome has a numeric
  // rank and all other outcomes have null. Quantify over every outcome pair.
  for (const sort of ['rank', '-rank']) {
    for (const a of outcomes) for (const b of outcomes) {
      claims.push(compare(`${sort} ${a} vs ${b}`, rows, factory(sort), rankKeys(sort === '-rank'), { pair: [a, b] }))
    }
  }
  const api = moduleOf(read(route), fromContracts)
  const series = moduleOf(read(trends), fromContracts)
  const provider = moduleOf(read(adapter), fromContracts)
  const competitor = rows.shape.competitors.element
  claims.push(
    compare('compareText', rows, (a, b) => compareText(a.queryText, b.queryText), ['queryText']),
    compare('representative keyword', seo.seoRankedKeywordSchema, by.define('isBetterRepresentativeKeyword'),
      ['rankOrganic', '-searchVolume', 'keyword'], { predicate: true }),
    compare('landing pages', seo.seoRankedKeywordPageSchema, by.inline('summarizeSeoRankedKeywordPages'),
      ['-top10Count', '-keywordCount', 'bestRank', 'url']),
    compare('market groups', seo.seoMarketRankingGroupSchema, ranking.inline('groupMarketRankings'),
      ['-counts.ranks11To20', '-counts.ranks21Plus', 'label', 'key']),
    compare('market top competitor', competitor, ranking.inline('marketRankingRow'), rival),
    compare('provider competitors', competitor, provider.inline('marketRankings'), rival),
    compare('run detail', rows, api.define('compareMarketRankings'), market),
    compare('planned searches', rows, api.inline('marketRankingPlan'), ['locationLabel', 'searchText']),
    compare('trend timeline', seo.seoTrendsSchema.shape.points.element, series.inline('trendSeries'), ['observedAt']),
    compare('trend suggestions', { shape: { instants: { type: 'object', shape: { size: { type: 'number' } } } } },
      series.inline('rankedKeywords'), ['-instants.size']),
  )
  return claims
}

export function orderClaims() {
  const { api, release } = acquireParser()
  const leases = []
  try {
    return assemble(file => {
      const lease = api.createSourceFileFromFile(resolve(file))
      leases.push(lease)
      return lease.sourceFile
    })
  } finally {
    for (const lease of leases) lease.dispose()
    release()
  }
}
