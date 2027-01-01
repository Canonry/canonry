// Project the three evidence counters, comparison set and publication path.
// Source normalization, matching and per-domain counts are inputs.
// The sum and percentage models own the selected reduction and wire rounding.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { percentOf } from '../../packages/contracts/src/index.ts'
import { percentOf as wirePercent } from '../../packages/contracts/src/ratio-unit.ts'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, method, name } from './syntax.mjs'

const file = 'packages/intelligence/src/competitor-landscape-history.ts'
const frameFile = 'packages/intelligence/src/share-of-voice-frame.ts'
export const landscapeRules = [
  { file, name: 'buildCompetitorLandscapeHistory' }, { file, name: 'finalizeRow' },
  { file: frameFile, name: 'buildShareOfVoiceFrame' },
]
export const landscapeLemmas = ['LandscapeCoverage', 'LandscapeSelection', 'LandscapeBasis', 'LandscapePublication']
const counts = ['answeredResults', 'sourceResults', 'missingAnswerTextResults']

function body(tree, id, parameters) {
  assert.equal(declarations(tree).get(id), 1, id)
  const fn = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === id)
  assert.ok(fn?.body && !fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
  assert.deepEqual(fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken && !p.questionToken)
    return name(p.name)
  }), parameters)
  return [...fn.body.statements]
}

function ref(node) {
  if (ts.isIdentifier(node)) return name(node)
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  return ref(node.expression) + '.' + name(node.name)
}

function unwrapped(node) {
  return ts.isParenthesizedExpression(node) ? unwrapped(node.expression) : node
}

function fields(node, omit = 0) {
  assert.ok(ts.isObjectLiteralExpression(node))
  const result = Object.create(null)
  const list = omit < 0 ? node.properties.slice(0, omit) : node.properties.slice(omit)
  for (const p of list) {
    assert.ok(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer))
    const key = name(p.name)
    assert.ok(!Object.hasOwn(result, key))
    result[key] = p.initializer ?? p.name
  }
  return result
}

function returned(stmt, omitFirst = false) {
  assert.ok(ts.isReturnStatement(stmt))
  return fields(stmt.expression, omitFirst ? 1 : 0)
}

function expr(node, vars) {
  const read = n => expr(n, vars)
  if (ts.isParenthesizedExpression(node)) return read(node.expression)
  if (ts.isNumericLiteral(node) && /^\d$/.test(node.text)) return node.text
  if (ts.isStringLiteral(node) && /^[a-z-]*$/.test(node.text)) return JSON.stringify(node.text)
  if (node.kind === ts.SyntaxKind.NullKeyword) return 'None'
  if (node.kind === ts.SyntaxKind.FalseKeyword) return 'false'
  if (node.kind === ts.SyntaxKind.TrueKeyword) return 'true'
  if (ts.isConditionalExpression(node)) return '(if ' + read(node.condition) + ' then ' + read(node.whenTrue) + ' else ' + read(node.whenFalse) + ')'
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.getText()
    assert.ok(['===', '!==', '>', '>=', '<', '<=', '&&', '||', '+'].includes(op))
    return '(' + read(node.left) + ' ' + op.replace('===', '==').replace('!==', '!=') + ' ' + read(node.right) + ')'
  }
  if (ts.isCallExpression(node)) {
    if (ts.isIdentifier(node.expression)) return 'LandscapePercent(' + call(node, 'percentOf', 2).map(read).join(', ') + ')'
    assert.ok(vars.candidate && ref(method(node, 'comparisonDomains', 'has', 1)[0]) === vars.candidate + '.domain')
    return 'member'
  }
  const key = ref(node)
  assert.ok(Object.hasOwn(vars, key), key)
  return vars[key]
}

// Don't let a new write, shadow, or early return hide in a section projected
// away (e.g. the nested source/alias loops). A nested helper function may
// return from itself, but still cannot touch the evidence counters.
function independent(nodes) {
  function visit(n, nested = false, inFn = false) {
    if (ts.isIdentifier(n)) assert.ok(!counts.includes(n.text), n.parent.getText())
    assert.ok(inFn || !ts.isReturnStatement(n))
    if (ts.isBreakStatement(n) || ts.isContinueStatement(n)) assert.ok(nested && !n.label)
    const isFn = ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)
    n.forEachChild(child => visit(child, !isFn && (nested || ts.isForOfStatement(n)), inFn || isFn))
  }
  for (const node of nodes) visit(node)
}

function tally(stmts) {
  const initial = new Map()
  const loops = []
  for (const s of stmts) {
    if (ts.isVariableStatement(s) && s.declarationList.flags & ts.NodeFlags.Let) {
      const list = s.declarationList.declarations
      assert.equal(list.length, 1)
      const id = name(list[0].name)
      assert.ok(counts.includes(id) && !initial.has(id))
      initial.set(id, expr(list[0].initializer, {}))
    } else if (ts.isForOfStatement(s) && initial.size === counts.length && ts.isPropertyAccessExpression(s.expression)
        && ref(s.expression) === 'options.snapshots') loops.push(s)
    else independent([s])
  }
  assert.equal(loops.length, 1)
  const [loop] = loops
  assert.ok(!loop.awaitModifier && ts.isBlock(loop.statement))
  const list = loop.initializer
  assert.ok(ts.isVariableDeclarationList(list) && list.flags & ts.NodeFlags.Const && list.declarations.length === 1)
  const row = name(list.declarations[0].name)
  const [textStmt, sourceStmt, sources, missing, answered, ...remaining] = loop.statement.statements
  const [text, trimmed] = declaration(textStmt)
  assert.ok(ts.isBinaryExpression(trimmed) && trimmed.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  const trim = trimmed.left
  assert.ok(ts.isCallExpression(trim) && !trim.questionDotToken && !trim.arguments.length)
  assert.ok(ts.isPropertyAccessExpression(trim.expression) && trim.expression.questionDotToken && name(trim.expression.name) === 'trim')
  assert.equal(ref(trim.expression.expression), row + '.answerText')
  const [items, load] = declaration(sourceStmt)
  assert.deepEqual(call(load, 'sourcesOf', 2).map(name), [row, 'prefixes'])
  const bindings = { [text]: 'text', [items + '.length']: 'r.sources' }
  const guards = new Map()
  for (const stmt of [sources, missing, answered]) {
    assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement)
    const writes = ts.isBlock(stmt.thenStatement) ? [...stmt.thenStatement.statements] : [stmt.thenStatement]
    const update = writes.shift()
    assert.ok(ts.isExpressionStatement(update) && ts.isPostfixUnaryExpression(update.expression))
    assert.equal(update.expression.operator, ts.SyntaxKind.PlusPlusToken)
    guards.set(name(update.expression.operand), expr(stmt.expression, bindings))
    if (stmt === answered) independent(writes)
    else assert.equal(writes.length, 0)
  }
  independent(remaining)
  const steps = counts.map(k => {
    assert.ok(guards.has(k))
    return 'prior.' + k + ' + (if ' + guards.get(k) + ' then 1 else 0)'
  })
  return `
opaque ghost function LandscapeFold(xs: seq<LandscapeInput>): LandscapeCounts
  decreases |xs|
{
  if |xs| == 0 then LandscapeCounts(${counts.map(k => initial.get(k)).join(', ')}) else
  var prior := LandscapeFold(xs[..|xs|-1]);
  var r := xs[|xs|-1];
  var text := if r.trimmed.Some? then r.trimmed.value else ${expr(trimmed.right, {})};
  LandscapeCounts(${steps.join(',\n    ')})
}
`
}

function local(stmt, id) {
  const [key, init] = declaration(stmt)
  assert.equal(key, id)
  return init
}

// The same publicationBlocker lowered by LemmaScript, now applied to
// the actual call operands. Keep an explicit override distinct from null.
function frame(tree) {
  const steps = body(tree, 'buildShareOfVoiceFrame', ['input'])
  imported(tree, '@canonry/canonry-contracts', 'percentOf')
  assert.equal(declarations(tree).get('publicationBlocker'), 1)
  assert.equal(declarations(tree).get('frameBasis'), 1)
  const out = returned(steps.pop())
  const reason = local(steps.pop(), 'reason')
  const [tracked, inherited, count] = call(local(steps.pop(), 'basis'), 'frameBasis', 3)
  assert.equal(ref(tracked), 'input.tracked')
  assert.ok(ts.isPropertyAccessExpression(inherited) && inherited.questionDotToken)
  assert.equal(name(inherited.expression), 'inherited')
  assert.equal(name(inherited.name), 'basis')
  assert.equal(ref(count), 'input.competitors.length')
  const denominator = local(steps.pop(), 'denominator')
  local(steps.pop(), 'competitorMentions')
  const [domainRow, key] = callback(method(local(steps.pop(), 'domains'), 'selected', 'map', 1)[0])
  assert.equal(ref(key), domainRow + '.domain')
  assert.equal(ref(out.basis), 'basis')
  assert.equal(ref(out.domains), 'domains')
  assert.equal(ref(out.comparison), 'selected')
  assert.ok(ts.isBinaryExpression(reason) && reason.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  assert.equal(ref(reason.left), 'input.unavailableReason')
  const vars = {
    'input.projectMentions': 'project', competitorMentions: 'rivals',
    'input.answeredResults': 'answers', 'input.classSelected': 'scoped',
    'domains.length': 'size', basis: 'basis', denominator: 'total', reason: 'reason',
  }
  const args = call(reason.right, 'publicationBlocker', 5).map(n => expr(n, vars))
  return selection(tree, steps) + `
ghost function LandscapeBasisOf(pop: LandscapePopulation): Option<string> {
  var tracked := LandscapeTracked(|pop.pins|);
  var inherited := if LandscapeInherit(tracked, !pop.whole.Undefined?) then pop.whole else Undefined;
  frameBasis(tracked, inherited, |LandscapeCandidates(pop)|)
}

ghost function LandscapeFrame(project: nat, rivals: nat, answers: int, scoped: bool,
    block: Option<string>, pop: LandscapePopulation, size: nat): LandscapeDecision {
  var basis := LandscapeBasisOf(pop);
  var total := ${expr(denominator, { 'input.projectMentions': 'project', competitorMentions: 'rivals' })};
  var reason := if block.Some? then block else publicationBlocker(${args.join(', ')});
  LandscapeDecision(basis, ${expr(out.denominator, vars)}, ${expr(out.availability, vars)}, ${expr(out.reason, vars)}, ${expr(out.score, vars)})
}
`
}

function finalize(tree) {
  const steps = body(tree, 'finalizeRow', ['row', 'answeredResults', 'mentionCredits', 'competitive'])
  assert.equal(steps.length, 1)
  const result = returned(steps[0])
  const vars = {
    'row.mentionCount': 'mentions', 'row.citationCount': 'citations',
    answeredResults: 'answers', mentionCredits: 'credits', competitive: 'publish',
  }
  const values = ['mentionCount', 'citationCount', 'answeredResults', 'shareOfVoice'].map(k => expr(result[k], vars))
  return `
ghost function LandscapeFinalize(mentions: nat, citations: nat, answers: int, credits: int, publish: bool): LandscapeRow {
  LandscapeRow(${values.join(', ')})
}
`
}

function callback(fn) {
  assert.ok(ts.isArrowFunction(fn) && !fn.modifiers && fn.parameters.length === 1)
  const [param] = fn.parameters
  assert.ok(!param.initializer && !param.dotDotDotToken)
  return [name(param.name), unwrapped(fn.body)]
}

function mapped(node, member, arity = 1) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === arity)
  const target = node.expression
  assert.ok(ts.isPropertyAccessExpression(target) && !target.questionDotToken && name(target.name) === member)
  return [target.expression, node.arguments[0]]
}

// Project one arbitrary domain at a time. Candidates are unique by domain
// within each Map. The index model separately checks the mentionsOf lookup.
function selection(tree, steps) {
  const floor = 'MIN_OBSERVED_ANSWERS'
  assert.equal(declarations(tree).get(floor), 1)
  const constant = tree.statements.find(s => ts.isVariableStatement(s) && s.declarationList.declarations[0].name.text === floor)
  const threshold = expr(local(constant, floor), {})
  assert.equal(steps.length, 3)
  const inherit = local(steps[0], 'inherited')
  assert.ok(ts.isConditionalExpression(inherit) && !declarations(tree).has('undefined'))
  const from = { 'input.tracked': 'tracked', undefined: 'false', 'input.observedFrame': 'supplied' }
  local(steps[1], 'mentionsOf')
  function branch(node) {
    if (ts.isConditionalExpression(node)) {
      const condition = expr(node.condition, { 'input.tracked': 'tracked', inherited: 'inherited' })
      return '(if ' + condition + ' then ' + branch(node.whenTrue) + ' else ' + branch(node.whenFalse) + ')'
    }
    const [items, fn] = mapped(node, 'map')
    const [row, result] = callback(fn)
    const pair = fields(result)
    if (ts.isIdentifier(pair.domain)) {
      assert.equal(ref(items), 'inherited.domains')
      assert.equal(name(pair.domain), row)
      const count = pair.mentions
      assert.ok(ts.isBinaryExpression(count) && count.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
      assert.equal(name(method(count.left, 'mentionsOf', 'get', 1)[0]), row)
      return '(if inWhole then Some(if present then mentions else ' + expr(count.right, {}) + ') else None)'
    }
    assert.equal(ref(pair.domain), row + '.domain')
    let predicate = 'present'
    if (ts.isCallExpression(items)) {
      const [list, filter] = mapped(items, 'filter')
      assert.equal(ref(list), 'input.competitors')
      const [entry, keep] = callback(filter)
      predicate += ' && ' + expr(keep, { [entry + '.mentions']: 'mentions', [floor]: threshold })
    } else assert.equal(ref(items), 'input.competitors')
    return '(if ' + predicate + ' then Some(' + expr(pair.mentions, { [row + '.mentions']: 'mentions' }) + ') else None)'
  }
  return `
ghost predicate LandscapeInherit(tracked: bool, supplied: bool) {
  ${expr(inherit, from)}
}

ghost function LandscapeSelected(tracked: bool, supplied: bool, inWhole: bool,
    present: bool, mentions: nat): Option<int> {
  var inherited := LandscapeInherit(tracked, supplied);
  ${branch(local(steps[2], 'selected'))}
}
`
}

function candidates(stmt, tracked) {
  const [rows, filter] = mapped(local(stmt, 'competitiveRows'), 'filter')
  const [entries, mapping] = mapped(rows, 'map')
  const [candidate, lookup] = callback(mapping)
  assert.ok(ts.isNonNullExpression(lookup))
  assert.equal(ref(method(lookup.expression, 'candidateRows', 'get', 1)[0]), candidate + '.domain')
  assert.ok(ts.isArrayLiteralExpression(entries) && entries.elements.length === 1 && ts.isSpreadElement(entries.elements[0]))
  const [population] = mapped(entries.elements[0].expression, 'values', 0)
  const [row, keep] = callback(filter)
  const vars = { 'pinned.size': 'pins', [row + '.mentionCount']: 'mentions', [row + '.citationCount']: 'citations' }
  return `
ghost predicate LandscapeTracked(pins: nat) {
  ${expr(tracked, { 'pinned.size': 'pins' })}
}

ghost predicate LandscapePresent(pins: nat, pinned: bool, observed: bool, mentions: nat, citations: nat) {
  var found := ${expr(population, { 'pinned.size': 'pins', pinned: 'pinned', observed: 'observed' })};
  found && ${expr(keep, vars)}
}

ghost function LandscapeCandidate(pins: nat, pinned: bool, observed: bool, supplied: bool, inWhole: bool,
    mentions: nat, citations: nat): Option<int> {
  var present := LandscapePresent(pins, pinned, observed, mentions, citations);
  LandscapeSelected(LandscapeTracked(pins), supplied, inWhole, present, mentions)
}
`
}

function publish(stmts) {
  const [rows, build, credits, allowed, members, end] = stmts
  const [input] = call(local(build, 'frame'), 'buildShareOfVoiceFrame', 1)
  assert.ok(ts.isObjectLiteralExpression(input))
  const spread = input.properties.at(-1)
  assert.ok(ts.isSpreadAssignment(spread))
  const conditional = unwrapped(spread.expression)
  assert.ok(ts.isConditionalExpression(conditional) && ref(conditional.condition) === 'options.observedFrame')
  assert.deepEqual(Object.keys(fields(conditional.whenFalse)), [])
  const scoped = fields(conditional.whenTrue)
  assert.deepEqual(Object.keys(scoped), ['observedFrame'])
  assert.equal(ref(scoped.observedFrame), 'options.observedFrame')
  const args = fields(input, -1)
  assert.ok(!Object.hasOwn(args, 'observedFrame'))
  const [row, competitor] = callback(method(args.competitors, 'competitiveRows', 'map', 1)[0])
  const pair = fields(competitor)
  assert.deepEqual([ref(pair.domain), ref(pair.mentions)], [row + '.identity.domain', row + '.mentionCount'])
  const countsIn = Object.fromEntries(counts.map(k => [k, 't.' + k]))
  const operands = { ...countsIn, 'options.shareOfVoiceEligible': 'scoped', 'options.shareOfVoiceUnavailableReason': 'block', 'projectRow.mentionCount': 'project' }
  const set = local(members, 'comparisonDomains')
  assert.ok(ts.isNewExpression(set) && name(set.expression) === 'Set')
  assert.deepEqual(set.arguments.map(ref), ['frame.domains'])
  const vars = { ...countsIn, 'frame.denominator': 'f.total', 'frame.availability': 'f.availability', 'frame.reason': 'f.reason' }
  assert.ok(ts.isReturnStatement(end) && ts.isObjectLiteralExpression(end.expression))
  const firstSpread = end.expression.properties[0]
  assert.ok(ts.isSpreadAssignment(firstSpread))
  const trendSpread = unwrapped(firstSpread.expression)
  assert.ok(ts.isConditionalExpression(trendSpread) && ref(trendSpread.condition) === 'mentionsByRun.size')
  assert.deepEqual(Object.keys(fields(trendSpread.whenFalse)), [])
  const trendFields = fields(trendSpread.whenTrue)
  assert.deepEqual(Object.keys(trendFields), ['mentionsByRun'])
  assert.equal(ref(trendFields.mentionsByRun), 'mentionsByRun')
  const out = returned(end, true)
  assert.ok(!Object.hasOwn(out, 'mentionsByRun'))
  assert.equal(ref(out.basis), 'frame.basis')
  assert.equal(ref(out.comparison), 'frame.comparison')
  const evidence = fields(out.evidence)
  const bindings = { ...vars, competitive: 'publish', mentionCredits: 'credits' }
  const visible = [...counts, 'mentionCredits'].map(k => expr(evidence[k], bindings))
  function result(node, collection) {
    let candidate
    let keep
    if (collection) {
      if (collection !== 'pinned') node = mapped(node, 'sort')[0]
      if (collection === 'observed') {
        const [rows, filter] = mapped(node, 'filter')
        const [entry, predicate] = callback(filter)
        keep = expr(predicate, { [entry + '.mentionCount']: 'entry.mentions', [entry + '.citationCount']: 'entry.citations' })
        node = rows
      }
      const [array, fn] = mapped(node, 'map')
      assert.ok(ts.isArrayLiteralExpression(array) && array.elements.length === 1 && ts.isSpreadElement(array.elements[0]))
      method(array.elements[0].expression, collection, 'values', 0)
      const [item, project] = callback(fn)
      candidate = item
      node = project
      assert.ok(!Object.hasOwn(bindings, candidate))
    }
    const [source, ...rest] = call(node, 'finalizeRow', 4)
    if (collection) {
      assert.ok(ts.isNonNullExpression(source))
      assert.equal(ref(method(source.expression, 'candidateRows', 'get', 1)[0]), candidate + '.domain')
    } else assert.equal(name(source), 'projectRow')
    const values = rest.map(n => expr(n, { ...bindings, candidate }))
    const value = 'LandscapeFinalize(' + (collection ? 'mentions, citations' : 'project, ownCitations') + ', ' + values.join(', ') + ')'
    return keep ? '(var entry := ' + value + '; if ' + keep + ' then Some(entry) else None)' : value
  }
  return candidates(rows, args.tracked) + `
ghost function LandscapeView(t: LandscapeCounts, project: nat, ownCitations: nat, rivals: nat, scoped: bool,
    block: Option<string>, pop: LandscapePopulation, size: nat, member: bool, mentions: nat, citations: nat): LandscapeOutput {
  var f := LandscapeFrame(${expr(args.projectMentions, operands)}, rivals, ${expr(args.answeredResults, operands)},
    ${expr(args.classSelected, operands)}, ${expr(args.unavailableReason, operands)}, pop, size);
  var credits := ${expr(local(credits, 'mentionCredits'), vars)};
  var publish := ${expr(local(allowed, 'competitive'), vars)};
  LandscapeOutput(LandscapeCounts(${visible.slice(0, 3).join(', ')}), ${visible.at(-1)},
    f.basis, ${expr(out.availability, vars)}, ${expr(out.reason, vars)}, f.score,
    ${result(out.project)}, ${result(out.pinned, 'pinned')},
    ${result(out.observed, 'observed')}, ${result(out.otherSources, 'others')})
}
`
}

export function landscapeProof() {
  assert.equal(percentOf, wirePercent)
  let program = ''
  for (const { tree, rule } of proofSources([{ file }, { file: frameFile }])) {
    if (rule.file === frameFile) program += frame(tree)
    else {
      imported(tree, '@canonry/canonry-contracts', 'percentOf')
      imported(tree, './share-of-voice-frame.js', 'buildShareOfVoiceFrame')
      assert.ok(!declarations(tree).has('Set'))
      assert.equal(declarations(tree).get('sourcesOf'), 1)
      const main = body(tree, 'buildCompetitorLandscapeHistory', ['options'])
      program += tally(main.slice(0, -6)) + finalize(tree) + publish(main.slice(-6))
    }
  }
  return program + readFileSync(new URL('./landscape.dfy', import.meta.url), 'utf8')
}
