// Read the live tally, reductions and publication branches. A normalized
// observation supplies the prose match for each domain. The competitors
// index is unique by project and domain. No assumption of disjoint aliases.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { percentOf } from '../../packages/contracts/src/index.ts'
import { percentOf as wire } from '../../packages/contracts/src/ratio-unit.ts'
import { proofSources } from './sources.mjs'
import { call, declaration, method, name } from './syntax.mjs'

const file = 'packages/intelligence/src/mention-share.ts'
export const mentionRules = ['emptyTally', 'toBreakdown', 'rankMentionShare', 'buildMentionShare'].map(name => ({ file, name }))
export const mentionLemmas = [
  'MentionObservations', 'MentionCounts', 'MentionTotals', 'RivalBound',
  'MentionDenominators', 'MentionPublication', 'MentionPartition', 'PublishedPopulations', 'MentionRollup',
]

function ref(node) {
  if (ts.isIdentifier(node)) return name(node)
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  return ref(node.expression) + '.' + name(node.name)
}

function local(stmt, key) {
  const [id, value] = declaration(stmt)
  assert.equal(id, key)
  return value
}

function get(record, key) {
  assert.ok(Object.hasOwn(record, key), key)
  return record[key]
}

function expr(node, vars) {
  const inner = n => expr(n, vars)
  if (ts.isParenthesizedExpression(node)) return inner(node.expression)
  if (ts.isNumericLiteral(node)) {
    assert.ok(/^\d$/.test(node.text))
    return node.text
  }
  if (ts.isStringLiteral(node)) {
    assert.match(node.text, /^[a-z -]*$/i)
    return JSON.stringify(node.text)
  }
  if (node.kind === ts.SyntaxKind.NullKeyword) return 'None'
  if (ts.isBinaryExpression(node)) {
    const op = get({ '===': '==', '!==': '!=', '&&': '&&', '||': '||', '+': '+', '-': '-', '>': '>', '<=': '<=' }, node.operatorToken.getText())
    return '(' + inner(node.left) + ' ' + op + ' ' + inner(node.right) + ')'
  }
  if (ts.isConditionalExpression(node)) return '(if ' + inner(node.condition) + ' then ' + inner(node.whenTrue) + ' else ' + inner(node.whenFalse) + ')'
  return get(vars, ref(node))
}

function methodCall(node, id, n = 1) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === n)
  assert.ok(ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken)
  assert.equal(name(node.expression.name), id)
  return [node.expression.expression, ...node.arguments]
}

function arrow(node, names) {
  assert.ok(ts.isArrowFunction(node) && !node.modifiers?.length)
  assert.deepEqual(params(node), names)
  return ts.isParenthesizedExpression(node.body) ? node.body.expression : node.body
}

function params(fn) {
  return fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken && !p.questionToken)
    return name(p.name)
  })
}

function fields(node, keys) {
  assert.ok(ts.isObjectLiteralExpression(node))
  const out = Object.create(null)
  for (const p of node.properties) {
    assert.ok(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))
    const key = name(p.name)
    assert.ok(!Object.hasOwn(out, key))
    out[key] = p.initializer ?? p.name
  }
  assert.deepEqual(new Set(Object.keys(out)), new Set(keys))
  return out
}

function guard(node) {
  assert.ok(ts.isIfStatement(node) && !node.elseStatement)
  return node.expression
}

function loop(node, list, id, count) {
  assert.ok(ts.isForOfStatement(node) && !node.awaitModifier && ts.isBlock(node.statement))
  assert.equal(ref(node.expression), list)
  const init = node.initializer
  assert.ok(ts.isVariableDeclarationList(init) && (init.flags & ts.NodeFlags.Const) && init.declarations.length === 1)
  assert.equal(name(init.declarations[0].name), id)
  const statements = node.statement.statements
  assert.equal(statements.length, count)
  return statements
}

function mapOf(node, source) {
  assert.ok(ts.isNewExpression(node) && name(node.expression) === 'Map' && node.arguments.length === 1)
  const [list, mapper] = methodCall(node.arguments[0], 'map')
  assert.equal(ref(list), source)
  const tuple = arrow(mapper, ['c'])
  assert.ok(ts.isArrayLiteralExpression(tuple) && tuple.elements.length === 2)
  assert.equal(ref(tuple.elements[0]), 'c.domain')
  return tuple.elements[1]
}

function skip(stmt, vars) {
  const condition = guard(stmt)
  assert.ok(ts.isContinueStatement(stmt.thenStatement) && !stmt.thenStatement.label)
  return expr(condition, vars)
}

function increase(stmt) {
  assert.ok(ts.isExpressionStatement(stmt) && ts.isPostfixUnaryExpression(stmt.expression))
  assert.equal(stmt.expression.operator, ts.SyntaxKind.PlusPlusToken)
  return ref(stmt.expression.operand)
}

function readCount(node, domain) {
  assert.ok(ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  const [counts, key] = methodCall(node.left, 'get')
  assert.equal(ref(counts), 'tally.competitorCounts')
  assert.equal(ref(key), domain + '.domain')
  return 'if d in tally.competitorCounts then tally.competitorCounts[d] else ' + expr(node.right)
}

// Project the map update at arbitrary domain d. Other domains never write
// this entry, so traversal order and overlaps between brands are immaterial.
function tally(empty, start) {
  assert.ok(ts.isReturnStatement(empty))
  const names = ['snapshotsTotal', 'snapshotsWithAnswerText', 'projectMentionSnapshots']
  const initial = fields(empty.expression, [...names, 'competitorCounts'])
  const zero = expr(mapOf(initial.competitorCounts, 'competitors'))
  const [matchers, ...rest] = start
  const tokens = mapOf(local(matchers, 'competitorMatchers'), 'options.competitors')
  const [usable] = call(tokens, 'compileBrandAliases', 1)
  const [brands] = call(usable, 'usableBrandAliases', 1)
  assert.ok(ts.isArrayLiteralExpression(brands) && brands.elements.length === 1 && ts.isSpreadElement(brands.elements[0]))
  assert.equal(ref(brands.elements[0].expression), 'c.brandTokens')
  const labels = { branded: '"branded"', nonBrand: '"non-brand"', unclassified: '""' }
  for (const id of ['nonBrand', 'branded', 'unclassified']) {
    assert.equal(ref(call(local(rest.shift(), id), 'emptyTally', 1)[0]), 'options.competitors')
  }
  const [choose, add, text, stop, answer, project, none, prepared, competitors] = loop(rest[0], 'snapshots', 'snap', 9)
  const selected = expr(local(choose, 'tally'), { ...labels, 'snap.queryClass': 'row.tag' })
  const content = local(text, 'text')
  assert.ok(ts.isBinaryExpression(content) && content.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  assert.equal(ref(content.left), 'snap.answerText')
  const blank = skip(stop, { 'text.length': '|text|' })
  const own = expr(guard(project), { 'snap.projectMentioned': 'row.projectMentioned' })
  const counts = {
    [increase(add)]: 'true', [increase(answer)]: '!blank', [increase(project.thenStatement)]: '!blank && ' + own,
  }
  const changes = names.map(k => 'tally.' + k + ' + (if ' + get(counts, 'tally.' + k) + ' then 1 else 0)')
  const noRivals = skip(none, { 'options.competitors.length': '|domains|' })
  const [prose] = call(local(prepared, 'prepared'), 'prepareBrandMatchText', 1)
  assert.equal(name(call(prose, 'answerProseForMentions', 1)[0]), 'text')
  const [matcher, found] = loop(competitors, 'options.competitors', 'competitor', 2)
  assert.equal(ref(method(local(matcher, 'matcher'), 'competitorMatchers', 'get', 1)[0]), 'competitor.domain')
  const condition = guard(found)
  assert.ok(ts.isBinaryExpression(condition) && condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  assert.equal(name(condition.left), 'matcher')
  assert.deepEqual(call(condition.right, 'matcherMatchesText', 2).map(name), ['matcher', 'prepared'])
  assert.ok(ts.isBlock(found.thenStatement) && found.thenStatement.statements.length === 1)
  const [set] = found.thenStatement.statements
  assert.ok(ts.isExpressionStatement(set))
  const [owner, key, value] = methodCall(set.expression, 'set', 2)
  assert.equal(ref(owner), 'tally.competitorCounts')
  assert.equal(ref(key), 'competitor.domain')
  assert.ok(ts.isBinaryExpression(value) && ts.isParenthesizedExpression(value.left))
  const op = get({ '+': '+', '-': '-' }, value.operatorToken.getText())
  const previous = readCount(value.left.expression, 'competitor')
  return `
opaque ghost function MentionFold(xs: seq<MentionInput>, tag: string, domains: set<string>): ShareCounts
  decreases |xs|
{
  if |xs| == 0 then ShareCounts(${names.map(k => expr(initial[k])).join(', ')}, map d | d in domains :: ${zero}) else
  var tally := MentionFold(xs[..|xs|-1], tag, domains);
  var row := xs[|xs|-1];
  if ${selected} != tag then tally else
  var text := if row.text.Some? then row.text.value else ${expr(content.right)};
  var blank := ${blank};
  ShareCounts(${changes.join(',\n    ')},
    map d | d in domains ::
      var oldCount := ${previous};
      if blank || ${noRivals} || d !in row.prose then oldCount else oldCount ${op} ${expr(value.right)})
}
`
}

function sorted(node) {
  const [rows, sort] = methodCall(node, 'sort')
  const comparator = arrow(sort, ['a', 'b'])
  assert.ok(ts.isBinaryExpression(comparator) && comparator.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  assert.equal(expr(comparator.left, { 'a.mentionSnapshots': 'left', 'b.mentionSnapshots': 'right' }), '(right - left)')
  // JS lexical tie-breaking and native sorting are exercised at runtime.
  const tie = comparator.right
  assert.ok(ts.isParenthesizedExpression(tie) && ts.isConditionalExpression(tie.expression))
  const c = tie.expression.condition
  assert.ok(ts.isBinaryExpression(c) && c.operatorToken.kind === ts.SyntaxKind.LessThanToken)
  assert.deepEqual([ref(c.left), ref(c.right)], ['a.domain', 'b.domain'])
  assert.equal(expr(tie.expression.whenFalse), '1')
  const yes = tie.expression.whenTrue
  assert.ok(ts.isPrefixUnaryExpression(yes) && yes.operator === ts.SyntaxKind.MinusToken && expr(yes.operand) === '1')
  return rows
}

function rowFor(node, ...extra) {
  const [all, mapper] = methodCall(node, 'map')
  assert.equal(name(all), 'competitors')
  const row = fields(arrow(mapper, ['c']), ['domain', 'mentionSnapshots', ...extra])
  assert.equal(ref(row.domain), 'c.domain')
  return row
}

function rank(stmts) {
  const [check, me, them, first, at, result] = stmts
  const blocked = expr(guard(check), { 'competitors.length': 'n', denom: 'denom' })
  assert.ok(ts.isReturnStatement(check.thenStatement) && ts.isArrayLiteralExpression(check.thenStatement.expression))
  assert.equal(check.thenStatement.expression.elements.length, 0)
  const shape = ['kind', 'domain', 'mentionSnapshots', 'share']
  const project = fields(local(me, 'project'), shape)
  const [rows, mapper] = methodCall(local(them, 'rivals'), 'map')
  const count = readCount(rowFor(sorted(rows)).mentionSnapshots, 'c')
  const rival = fields(arrow(mapper, ['c']), shape)
  assert.ok(ts.isStringLiteral(project.kind) && project.kind.text === 'project')
  assert.ok(ts.isStringLiteral(rival.kind) && rival.kind.text === 'competitor')
  assert.ok(project.domain.kind === ts.SyntaxKind.NullKeyword && ref(rival.domain) === 'c.domain')
  const inputs = { 'tally.projectMentionSnapshots': 'tally.projectMentionSnapshots', 'c.mentionSnapshots': 'count', denom: 'denom' }
  const values = [project, rival].map(r => {
    const q = r.share
    assert.ok(ts.isBinaryExpression(q) && q.operatorToken.kind === ts.SyntaxKind.SlashToken)
    return [r.mentionSnapshots, q.left, q.right].map(n => expr(n, inputs)).join(', ')
  })
  const [predicate] = method(local(first, 'firstNotAbove'), 'rivals', 'findIndex', 1)
  const precedes = expr(arrow(predicate, ['row']), { 'row.mentionSnapshots': 'count', 'project.mentionSnapshots': 'tally.projectMentionSnapshots' })
  const pos = local(at, 'at')
  assert.ok(ts.isConditionalExpression(pos) && ts.isBinaryExpression(pos.condition))
  const { left, operatorToken, right } = pos.condition
  assert.ok(name(left) === 'firstNotAbove' && operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
  assert.ok(ts.isPrefixUnaryExpression(right) && right.operator === ts.SyntaxKind.MinusToken && expr(right.operand) === '1')
  assert.equal(ref(pos.whenTrue), 'rivals.length')
  assert.equal(name(pos.whenFalse), 'firstNotAbove')
  assert.ok(ts.isReturnStatement(result) && ts.isArrayLiteralExpression(result.expression) && result.expression.elements.length === 3)
  const [before, middle, after] = result.expression.elements
  assert.ok(ts.isSpreadElement(before) && ts.isSpreadElement(after) && name(middle) === 'project')
  const [zero, limit] = method(before.expression, 'rivals', 'slice', 2)
  assert.equal(expr(zero), '0')
  assert.equal(name(limit), 'at')
  assert.equal(name(method(after.expression, 'rivals', 'slice', 1)[0]), 'at')
  return `
ghost predicate ShareRanking(n: nat, denom: int) { !${blocked} }
ghost function RankingOperands(tally: ShareCounts, d: string, denom: int): ShareRankingPair {
  var count := ${count};
  ShareRankingPair(${values.join(', ')}, ${precedes})
}
`
}

function breakdown([sum, total, list, end]) {
  const [values, combine, zero] = methodCall(local(sum, 'competitorMentionSnapshots'), 'reduce', 2)
  assert.ok(ts.isArrayLiteralExpression(values) && values.elements.length === 1 && ts.isSpreadElement(values.elements[0]))
  const [source] = methodCall(values.elements[0].expression, 'values', 0)
  assert.equal(ref(source), 'tally.competitorCounts')
  const add = expr(arrow(combine, ['a', 'b']), { a: 'before', b: 'value' })
  const [mapping, filter] = methodCall(sorted(local(list, 'perCompetitor')), 'filter')
  const row = rowFor(mapping, 'shareOfCompetitiveTotal')
  const include = expr(arrow(filter, ['row']), { 'row.mentionSnapshots': 'n' })
  const rate = row.shareOfCompetitiveTotal
  assert.ok(ts.isBinaryExpression(rate) && rate.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken && expr(rate.right) === '0')
  const [part, whole] = call(rate.left, 'percentOf', 2)
  assert.equal(name(whole), 'competitorMentionSnapshots')
  const args = { competitorMentionSnapshots: 'other', denom: 'denom' }
  for (const k of ['projectMentionSnapshots', 'snapshotsTotal', 'snapshotsWithAnswerText']) args['tally.' + k] = 'tally.' + k
  assert.ok(ts.isReturnStatement(end))
  const stats = ['snapshotsTotal', 'snapshotsWithAnswerText', 'projectMentionSnapshots', 'competitorMentionSnapshots', 'combinedMentionSnapshots']
  const cols = fields(end.expression, [...stats, 'perCompetitor', 'ranking', 'score'])
  assert.equal(name(cols.perCompetitor), 'perCompetitor')
  const [counts, rivals, base] = call(cols.ranking, 'rankMentionShare', 3)
  assert.equal(name(counts), 'tally')
  assert.equal(name(rivals), 'competitors')
  const operands = call(cols.score, 'percentOf', 2).map(n => expr(n, args))
  return `
opaque ghost function ShareSum(tally: ShareCounts, order: seq<string>): int
  decreases |order|
{
  if |order| == 0 then ${expr(zero)} else
  var before := ShareSum(tally, order[..|order|-1]);
  var d := order[|order|-1];
  var value := if d in tally.competitorCounts then tally.competitorCounts[d] else 0;
  ${add}
}
ghost function RivalShare(tally: ShareCounts, d: string, other: int): Option<ShareOperand> {
  var n := ${readCount(row.mentionSnapshots, 'c')};
  if ${include} then Some(ShareOperand(${readCount(part, 'c')}, other)) else None
}
ghost function RankingBase(tally: ShareCounts, other: int): int {
  var denom := ${expr(local(total, 'denom'), args)};
  ${expr(base, args)}
}
ghost function ShareView(tally: ShareCounts, n: nat, other: int): ShareSummary {
  var denom := ${expr(local(total, 'denom'), args)};
  ShareSummary(${stats.map(k => expr(cols[k], args)).join(', ')},
    ShareRanking(n, RankingBase(tally, other)), SharePercent(${operands.join(', ')}))
}
`
}

// Display copy stays outside the tally model. Reject unmodeled mutations
// and calls in omitted fields, including interpolations.
function checkPresentation(node) {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return
  if (ts.isPropertyAccessExpression(node)) { ref(node); return }
  if (ts.isTemplateExpression(node)) {
    for (const part of node.templateSpans) checkPresentation(part.expression)
    return
  }
  if (ts.isConditionalExpression(node)) {
    checkPresentation(node.condition)
    checkPresentation(node.whenTrue)
    checkPresentation(node.whenFalse)
    return
  }
  if (ts.isBinaryExpression(node)) {
    assert.ok(['===', '>', '&&'].includes(node.operatorToken.getText()))
    checkPresentation(node.left)
    checkPresentation(node.right)
    return
  }
  if (ts.isCallExpression(node)) {
    if (ts.isIdentifier(node.expression) && name(node.expression) === 'describe') {
      const parts = fields(call(node, 'describe', 1)[0], ['scope', 'breakdown', 'branded'])
      for (const arg of Object.values(parts)) checkPresentation(arg)
      return
    }
    const args = call(node, 'scopeLabel', 2)
    for (const arg of args) checkPresentation(arg)
    return
  }
  assert.ok(ts.isArrayLiteralExpression(node) && !node.elements.length)
}

function publish([scope, lead, brand, tooltip, empty, noRivals, score, denom, noClass, noText, noMatch, result]) {
  const labels = { 'options.classificationAvailable': 'hint', 'branded.snapshotsTotal': 'b.snapshotsTotal', 'nonBrand.snapshotsTotal': 'a.snapshotsTotal' }
  const args = call(local(scope, 'scope'), 'mentionShareScope', 3).map(n => expr(n, labels))
  function choose(stmt, id) {
    const list = stmt.declarationList
    assert.ok(ts.isVariableStatement(stmt) && (list.flags & ts.NodeFlags.Let) && list.declarations.length === 1)
    assert.equal(name(list.declarations[0].name), id)
    const [target, frame] = call(list.declarations[0].initializer, 'toBreakdown', 2)
    assert.equal(ref(frame), 'options.competitors')
    return expr(target, { scope: 'scope', nonBrand: 'a', branded: 'b', unclassified: 'u' })
  }
  const tip = local(tooltip, 'tooltip')
  assert.ok(ts.isConditionalExpression(tip) && ts.isStringLiteral(tip.whenTrue) && ts.isStringLiteral(tip.whenFalse))
  expr(tip.condition, { scope: 'scope' })
  const vars = { ...labels, 'snapshots.length': 'size', 'options.competitors.length': 'n',
    scope: 'scope', headline: 'headline', brandedBreakdown: 'branded',
    'headline.snapshotsTotal': 'headline.snapshotsTotal', 'headline.snapshotsWithAnswerText': 'headline.snapshotsWithAnswerText',
    'headline.projectMentionSnapshots': 'headline.projectMentionSnapshots',
    'headline.competitorMentionSnapshots': 'headline.competitorMentionSnapshots', 'headline.score': 'headline.score',
    score: 'score', denom: 'denom' }
  function reply(stmt, scope, rated) {
    assert.ok(ts.isReturnStatement(stmt))
    const meta = ['label', 'delta', 'description', 'tooltip', 'trend']
    const data = fields(stmt.expression, [...meta, 'value', 'scope', 'breakdown', 'branded', 'tone', ...(rated ? ['progress'] : [])])
    for (const key of meta) checkPresentation(data[key])
    const parts = ['scope', 'breakdown', 'branded'].map(key => expr(data[key], scope))
    if (rated) {
      const [value] = call(data.value, 'formatPercent', 1)
      assert.ok(ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.SlashToken)
      assert.equal(name(call(data.tone, 'mentionShareTone', 1)[0]), 'score')
      parts.push('"rated"', expr(data.progress, scope), 'Some(ShareOperand(' + expr(value.left, scope) + ', ' + expr(value.right, scope) + '))')
    } else {
      assert.ok(!data.progress && ts.isStringLiteral(data.tone) && data.tone.text === 'neutral')
      parts.push(expr(data.value, scope), 'None', 'None')
    }
    return 'ShareDisplay(' + parts.join(', ') + ')'
  }
  function branch(stmt) {
    const condition = expr(guard(stmt), vars)
    assert.ok(ts.isBlock(stmt.thenStatement))
    const body = [...stmt.thenStatement.statements]
    const final = body.pop()
    const scope = { ...vars }
    for (const item of body) {
      if (ts.isVariableStatement(item)) {
        assert.equal(ref(local(item, 'brandedAnswers')), 'brandedBreakdown.snapshotsWithAnswerText')
        continue
      }
      const update = item.expression
      assert.ok(ts.isExpressionStatement(item) && ts.isBinaryExpression(update) && update.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      const target = name(update.left)
      assert.ok(['headline', 'brandedBreakdown'].includes(target))
      assert.ok(ts.isObjectLiteralExpression(update.right) && update.right.properties.length === 2)
      const [base, value] = update.right.properties
      assert.ok(ts.isSpreadAssignment(base) && ts.isPropertyAssignment(value) && name(value.name) === 'score')
      scope[target] = expr(base.expression, scope) + '.(score := ' + expr(value.initializer, scope) + ')'
    }
    return 'if ' + condition + ' then ' + reply(final, scope, false) + ' else'
  }
  return `
opaque ghost function SharePublish(hint: Option<bool>, size: nat, n: nat, a: ShareSummary, b: ShareSummary, u: ShareSummary): ShareDisplay {
  var scope := mentionShareScope(${args.join(', ')});
  var headline := ${choose(lead, 'headline')};
  var branded := ${choose(brand, 'brandedBreakdown')};
  ${branch(empty)}
  ${branch(noRivals)}
  var score := ${expr(local(score, 'score'), vars)};
  var denom := ${expr(local(denom, 'denom'), vars)};
  ${branch(noClass)}
  ${branch(noText)}
  ${branch(noMatch)}
  ${reply(result, vars, true)}
}
`
}

export function mentionProof() {
  assert.equal(percentOf, wire)
  for (const { tree } of proofSources([{ file }])) {
    const functions = new Map()
    const needed = new Set(['answerProseForMentions', 'compileBrandAliases', 'formatPercent', 'matcherMatchesText', 'percentOf', 'prepareBrandMatchText', 'usableBrandAliases'])
    for (const stmt of tree.statements) {
      if (ts.isImportDeclaration(stmt)) {
        assert.equal(stmt.moduleSpecifier.text, '@canonry/canonry-contracts')
        const clause = stmt.importClause
        assert.ok(!clause.isTypeOnly && !clause.name && ts.isNamedImports(clause.namedBindings))
        for (const m of clause.namedBindings.elements) if (!m.isTypeOnly) assert.ok(!m.propertyName && needed.delete(name(m.name)))
      } else if (ts.isFunctionDeclaration(stmt)) {
        const id = name(stmt.name)
        assert.ok(id !== 'Map' && !functions.has(id))
        functions.set(id, stmt)
      } else assert.ok(ts.isExportDeclaration(stmt) || ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt))
    }
    assert.equal(needed.size, 0)
    function body(id, args, size) {
      const fn = functions.get(id)
      assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
      assert.deepEqual(params(fn), args)
      assert.equal(fn.body.statements.length, size, id)
      return fn.body.statements
    }
    const main = body('buildMentionShare', ['snapshots', 'options'], 17)
    return tally(body('emptyTally', ['competitors'], 1)[0], main.slice(0, 5)) +
      rank(body('rankMentionShare', ['tally', 'competitors', 'denom'], 6)) +
      breakdown(body('toBreakdown', ['tally', 'competitors'], 4)) + publish(main.slice(5)) +
      readFileSync(new URL('./mention.dfy', import.meta.url), 'utf8')
  }
  throw new Error('Missing mention share')
}
