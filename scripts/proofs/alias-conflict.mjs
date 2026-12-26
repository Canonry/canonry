// The matcher starts with segmented words and UTF-16 keys. Treat Intl, Unicode
// normalization, the prefilter, domain normalization and JS collection methods
// as boundaries. A short name needs a real whole-word hit in the stored spelling.
// Only decision membership is modeled, not message text, order or output caps.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { MIN_BRAND_ALIAS_KEY_LENGTH, MIN_DOMAIN_BRAND_KEY_LENGTH } from '../../packages/contracts/src/answer-visibility.ts'
import { proofSources } from './sources.mjs'
import { binary, call, declaration, declarations, imported, method, name } from './syntax.mjs'

const reader = 'packages/contracts/src/brand-matching.ts'
const planner = 'packages/contracts/src/competitor-aliases.ts'

export const aliasLemmas = [
  'AliasFirstWins', 'AliasConcat', 'AliasAllowedFirst', 'AliasDisplayedFirst', 'AliasPrecedence',
  'AliasPrefix', 'AliasReadPrefix', 'AliasReadHit', 'AliasSpelling', 'AliasShort',
  'AliasSelection', 'AliasBlockedAdds', 'AliasManual', 'AliasAutoPolicy', 'AliasAutoPair', 'AliasIsolation',
]

function params(fn, expected) {
  assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
  assert.deepEqual(fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken && !p.questionToken)
    return name(p.name)
  }), expected)
  return fn.body
}

function local(stmt, id) {
  const [key, init] = declaration(stmt)
  assert.equal(key, id)
  return init
}

function binding(fn, id) {
  const matches = fn.body.statements.filter(s => ts.isVariableStatement(s)
    && s.declarationList.declarations.some(d => d.name.getText() === id))
  assert.equal(matches.length, 1, id)
  return local(matches[0], id)
}

function callback(node, args, site) {
  assert.ok(ts.isArrowFunction(node))
  site(node)
  return params(node, args)
}

function expr(node, names) {
  if (ts.isBinaryExpression(node)) return binary(node, child => expr(child, names))
  if (ts.isPrefixUnaryExpression(node)) {
    assert.equal(node.operator, ts.SyntaxKind.ExclamationToken)
    return '!(' + expr(node.operand, names) + ')'
  }
  const key = node.getText()
  assert.ok(Object.hasOwn(names, key), key)
  return names[key]
}

function guard(stmt) {
  assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement)
  return stmt.expression
}

function ret(stmt) {
  assert.ok(ts.isReturnStatement(stmt))
  return stmt.expression
}

function field(object, key) {
  assert.ok(ts.isObjectLiteralExpression(object))
  const matches = object.properties.filter(p => p.name?.getText() === key)
  assert.equal(matches.length, 1, key)
  return ts.isShorthandPropertyAssignment(matches[0]) ? name(matches[0].name) : matches[0].initializer.getText()
}

function statement(stmt, expected) {
  assert.equal(stmt.getText(), expected)
}

function counted(loop, variable, from, list) {
  assert.ok(ts.isForStatement(loop) && ts.isBlock(loop.statement))
  statement(loop.initializer, 'let ' + variable + ' = ' + from)
  statement(loop.condition, variable + ' < ' + list + '.length')
  statement(loop.incrementor, variable + '++')
  return [...loop.statement.statements]
}

// The prefix can be pruned arbitrarily. Every successful path must still
// append one word at a time and end on an exact key. Check that no earlier
// return can bypass the loop and that compilation only adds joined keys.
function readLoop(fn, tree) {
  const shortConst = tree.statements.find(s => ts.isVariableStatement(s)
    && s.declarationList.declarations.some(d => d.name.getText() === 'SHORT_KEY_LENGTH'))
  assert.ok(shortConst)
  statement(local(shortConst, 'SHORT_KEY_LENGTH'), '4')
  const key = params(fn('brandKeyFromText'), ['value']).statements
  assert.equal(key.length, 1)
  statement(ret(key[0]), "brandWords(value).join('')")
  const size = params(fn('brandKeyLength', false), ['key']).statements
  assert.equal(size.length, 1)
  statement(ret(size[0]), '[...key].length')
  const compileFn = fn('compileBrandAliases')
  assert.ok(!compileFn.asteriskToken && !compileFn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
  assert.deepEqual(compileFn.parameters.map(p => name(p.name)), ['aliases', 'minKeyLength'])
  assert.ok(!compileFn.parameters[0].initializer && !compileFn.parameters[0].dotDotDotToken && !compileFn.parameters[0].questionToken)
  assert.ok(!compileFn.parameters[1].dotDotDotToken && !compileFn.parameters[1].questionToken)
  statement(compileFn.parameters[1].initializer, '1')
  const compiler = compileFn.body.statements
  assert.equal(compiler.length, 4)
  const [keys, longest, each, result] = compiler
  statement(local(keys, 'keys'), 'new Set<string>()')
  statement(longest, 'let longest = 0')
  assert.ok(ts.isForOfStatement(each) && !each.awaitModifier)
  statement(each.initializer, 'const alias')
  statement(each.expression, 'aliases')
  const compile = each.statement.statements
  assert.equal(compile.length, 5)
  statement(compile[0], 'if (!alias) continue')
  statement(local(compile[1], 'key'), 'brandKeyFromText(alias)')
  statement(compile[2], 'if (!key || key.length < minKeyLength) continue')
  statement(compile[3], 'keys.add(key)')
  statement(compile[4], 'if (key.length > longest) longest = key.length')
  statement(ret(result), '{ keys, longest }')
  const entry = params(fn('textContainsAnyBrandAlias'), ['text', 'aliases']).statements
  assert.equal(entry.length, 1)
  statement(ret(entry[0]), 'matcherMatchesText(compileBrandAliases(aliases), text)')
  const anyCase = params(fn('textContainsAnyBrandAliasInAnyCase'), ['text', 'aliases']).statements
  assert.equal(anyCase.length, 4)
  statement(local(anyCase[0], 'matcher'), 'compileBrandAliases(aliases)')
  statement(guard(anyCase[1]), '!text || matcher.keys.size === 0')
  assert.equal(ret(anyCase[1].thenStatement).kind, ts.SyntaxKind.FalseKeyword)
  statement(local(anyCase[2], 'prepared'), 'prepareBrandMatchText(text)')
  statement(ret(anyCase[3]), 'prepared !== null && preparedTextMatches(matcher, prepared, IN_ANY_CASE)')
  const counts = params(fn('keyCounts'), ['matcher', 'candidate', 'loose', 'hyphenTails', 'start', 'end', 'inCapitals']).statements
  assert.equal(counts.length, 5)
  const notKey = expr(guard(counts[0]), { 'matcher.keys.has(candidate)': '(next in keys)' })
  assert.equal(ret(counts[0].thenStatement).kind, ts.SyntaxKind.FalseKeyword)
  const longFloor = guard(counts[1])
  assert.ok(ts.isBinaryExpression(longFloor))
  statement(longFloor.left, 'candidate.length')
  assert.equal(longFloor.operatorToken.kind, ts.SyntaxKind.GreaterThanEqualsToken)
  statement(longFloor.right, 'SHORT_KEY_LENGTH')
  assert.equal(ret(counts[1].thenStatement).kind, ts.SyntaxKind.TrueKeyword)
  const isLoose = expr(guard(counts[2]), { loose: 'loose' })
  assert.equal(ret(counts[2].thenStatement).kind, ts.SyntaxKind.FalseKeyword)
  statement(local(counts[3], 'endsHyphenatedWord'), 'hyphenTails.has(start) && !hyphenTails.has(end + 1)')
  const hyphenOk = expr(ret(counts[4]), { endsHyphenatedWord: 'endsHyphen', 'inCapitals(start, end)': 'caps' })
  const outerEntry = params(fn('matcherMatchesText'), ['matcher', 'text']).statements
  assert.equal(outerEntry.length, 4)
  statement(guard(outerEntry[0]), '!text || matcher.keys.size === 0')
  assert.equal(ret(outerEntry[0].thenStatement).kind, ts.SyntaxKind.FalseKeyword)
  statement(local(outerEntry[1], 'prepared'), "typeof text === 'string' ? prepareBrandMatchText(text) : text")
  statement(guard(outerEntry[2]), '!prepared')
  assert.equal(ret(outerEntry[2].thenStatement).kind, ts.SyntaxKind.FalseKeyword)
  statement(ret(outerEntry[3]), 'preparedTextMatches(matcher, prepared, null)')
  const body = params(fn('preparedTextMatches'), ['matcher', 'prepared', 'inCapitals']).statements
  assert.equal(body.length, 8)
  statement(body[0], 'let possible = false')
  const prefilter = body[1]
  assert.ok(ts.isForOfStatement(prefilter) && !prefilter.awaitModifier)
  statement(prefilter.initializer, 'const key')
  statement(prefilter.expression, 'matcher.keys')
  assert.equal(prefilter.statement.statements.length, 1)
  const [possible] = prefilter.statement.statements
  statement(guard(possible), 'prepared.stripped.includes(key)')
  assert.deepEqual(possible.thenStatement.statements.map(node => node.getText()), ['possible = true', 'break'])
  statement(guard(body[2]), '!possible')
  assert.equal(ret(body[2].thenStatement).kind, ts.SyntaxKind.FalseKeyword)
  statement(local(body[3], 'runs'), 'wordsOfPreparedText(prepared)')
  statement(body[4], 'const { words, tight, hyphenTails } = runs')
  statement(local(body[5], 'capitals'), 'inCapitals ?? capitalsInPlace(prepared, runs)')
  const outer = counted(body[6], 'start', '0', 'words')
  assert.equal(outer.length, 3)
  statement(outer[0], "let candidate = ''")
  statement(outer[1], 'let loose = false')
  const inner = counted(outer[2], 'end', 'start', 'words')
  assert.equal(inner.length, 4)
  const [tighten, append, hit, stop] = inner
  statement(guard(tighten), 'end > start && !tight[end]')
  statement(tighten.thenStatement, 'loose = true')
  assert.ok(ts.isExpressionStatement(append) && ts.isBinaryExpression(append.expression))
  assert.equal(append.expression.operatorToken.kind, ts.SyntaxKind.PlusEqualsToken)
  statement(append.expression.left, 'candidate')
  const word = expr(append.expression.right, { 'words[end]': 'ws[0]' })
  const match = expr(guard(hit), {
    'keyCounts(matcher, candidate, loose, hyphenTails, start, end, capitals)': 'AliasKeyCounts(next, keys, nextLoose, endsHyphen(start, end), caps(start, end))',
  })
  assert.equal(ret(hit.thenStatement).kind, ts.SyntaxKind.TrueKeyword)
  statement(guard(stop), 'candidate.length >= matcher.longest')
  assert.ok(ts.isBreakStatement(stop.thenStatement) && !stop.thenStatement.label)
  assert.equal(ret(body[7]).kind, ts.SyntaxKind.FalseKeyword)
  return `
ghost predicate AliasKeyCounts(next: AliasKey, keys: set<AliasKey>, loose: bool, endsHyphen: bool, caps: bool) {
  if ${notKey} then false
  else if |next| >= 4 then true
  else if ${isLoose} then false
  else ${hyphenOk}
}

ghost predicate AliasReadAt(ws: seq<AliasKey>, cur: AliasKey, loose: bool, start: nat, end: nat,
                            keys: set<AliasKey>, cap: nat,
                            tight: nat -> bool, endsHyphen: (nat, nat) -> bool, caps: (nat, nat) -> bool)
  decreases |ws|
{
  if |ws| == 0 then false else
  var nextLoose := loose || (end > start && !tight(end));
  var next := cur + ${word};
  if ${match} then true
  else if |next| >= cap then false
  else AliasReadAt(ws[1..], next, nextLoose, start, end + 1, keys, cap, tight, endsHyphen, caps)
}

ghost predicate AliasReadsFrom(ws: seq<AliasKey>, start: nat, keys: set<AliasKey>, cap: nat,
                               tight: nat -> bool, endsHyphen: (nat, nat) -> bool, caps: (nat, nat) -> bool)
  decreases |ws|
{
  |ws| > 0 && (
    AliasReadAt(ws, [], false, start, start, keys, cap, tight, endsHyphen, caps) ||
    AliasReadsFrom(ws[1..], start + 1, keys, cap, tight, endsHyphen, caps)
  )
}

ghost predicate AliasReads(ws: seq<AliasKey>, keys: set<AliasKey>, cap: nat,
                           tight: nat -> bool, endsHyphen: (nat, nat) -> bool, caps: (nat, nat) -> bool) {
  AliasReadsFrom(ws, 0, keys, cap, tight, endsHyphen, caps)
}
`
}

function overlap(fn, site) {
  const identity = params(fn('identityName'), ['name']).statements
  assert.equal(identity.length, 1)
  statement(ret(identity[0]), '{ name, key: brandKeyFromText(name) }')
  const domainNames = params(fn('domainIdentityNames'), ['domain']).statements
  assert.equal(domainNames.length, 2)
  statement(local(domainNames[0], 'labelKey'), 'brandKeyFromText(brandLabelFromDomain(domain))')
  const domainMap = ret(domainNames[1])
  assert.ok(ts.isCallExpression(domainMap) && !domainMap.questionDotToken && domainMap.arguments.length === 1)
  statement(domainMap.expression, 'competitorBrandAliases({ domain }).map')
  const domainEntry = callback(domainMap.arguments[0], ['alias'], site).statements
  assert.equal(domainEntry.length, 2)
  statement(local(domainEntry[0], 'name'), 'identityName(alias)')
  statement(ret(domainEntry[1]), 'name.key === labelKey && brandKeyLength(labelKey) < MIN_DOMAIN_BRAND_KEY_LENGTH ? { ...name, wordsOnly: true } : name')
  const spell = params(fn('writtenWordsSpell'), ['name', 'key']).statements
  assert.equal(spell.length, 3)
  statement(local(spell[0], 'words'), 'brandWords(name)')
  const spellOuter = counted(spell[1], 'start', '0', 'words')
  assert.equal(spellOuter.length, 2)
  statement(spellOuter[0], "let joined = ''")
  const spellInner = spellOuter[1]
  assert.ok(ts.isForStatement(spellInner) && ts.isBlock(spellInner.statement))
  statement(spellInner.initializer, 'let end = start')
  statement(spellInner.condition, 'end < words.length && joined.length < key.length')
  statement(spellInner.incrementor, 'end++')
  assert.equal(spellInner.statement.statements.length, 2)
  statement(spellInner.statement.statements[0], 'joined += words[end]')
  statement(spellInner.statement.statements[1], 'if (joined === key) return true')
  assert.equal(ret(spell[2]).kind, ts.SyntaxKind.FalseKeyword)
  const found = params(fn('foundIn'), ['inner', 'outer']).statements
  assert.equal(found.length, 3)
  const [empty, short, contained] = found
  const missing = expr(guard(empty), { 'inner.key': '(|a| != 0)' })
  assert.equal(ret(empty.thenStatement).kind, ts.SyntaxKind.FalseKeyword)
  const shortGuard = guard(short)
  assert.ok(ts.isBinaryExpression(shortGuard) && shortGuard.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  const floor = shortGuard.left
  assert.ok(ts.isBinaryExpression(floor))
  statement(floor.left, 'inner.key.length')
  assert.equal(floor.operatorToken.kind, ts.SyntaxKind.LessThanToken)
  statement(floor.right, 'MIN_BRAND_ALIAS_KEY_LENGTH')
  assert.ok(Number.isSafeInteger(MIN_BRAND_ALIAS_KEY_LENGTH))
  statement(shortGuard.right, 'inner.wordsOnly')
  statement(ret(short.thenStatement), 'writtenWordsSpell(outer.name, inner.key)')
  statement(ret(contained), 'outer.key.includes(inner.key)')
  const policy = params(fn('namesOverlap'), ['a', 'b']).statements
  assert.equal(policy.length, 1)
  const decision = expr(ret(policy[0]), {
    'foundIn(a, b)': 'AliasFound(a, aWordsOnly, b, ab)', 'foundIn(b, a)': 'AliasFound(b, bWordsOnly, a, ba)',
  })
  const search = params(fn('overlappingName'), ['alias', 'names']).statements
  assert.equal(search.length, 1)
  const choose = ret(search[0])
  assert.ok(ts.isBinaryExpression(choose) && choose.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  const tests = [choose.left, choose.right].map(find => {
    const [check] = method(find, 'names', 'find', 1)
    return expr(callback(check, ['name'], site), {
      'name.key': 'b.key', 'alias.key': 'a', 'namesOverlap(alias, name)': 'AliasOverlap(a, false, b.key, b.wordsOnly, b.ab, b.ba)',
    })
  })
  return `
ghost predicate AliasFound(a: AliasKey, aWordsOnly: bool, b: AliasKey, whole: bool) {
  if ${missing} then false else if |a| < ${MIN_BRAND_ALIAS_KEY_LENGTH} || aWordsOnly then whole else AliasContains(a, b)
}

ghost predicate AliasOverlap(a: AliasKey, aWordsOnly: bool, b: AliasKey, bWordsOnly: bool, ab: bool, ba: bool) {
  ${decision}
}

ghost predicate AliasAny(a: AliasKey, xs: seq<AliasName>) {
  (exists b :: b in xs && ${tests[0]}) || (exists b :: b in xs && ${tests[1]})
}
`
}

// Keep the two passes distinct. A domain wins over an alias on the same
// entry. A pin can cause rejection, but never becomes a blocked domain add.
function manual(fn, site) {
  const normalized = method(binding(fn, 'normalized'), 'entries', 'map', 1)[0]
  const setup = params(normalized, ['entry']).statements
  assert.equal(setup.length, 2)
  statement(local(setup[0], 'aliases'), 'normalizeCompetitorAliases(entry.aliases)')
  const record = ret(setup[1])
  assert.equal(record.properties.length, 7)
  assert.equal(field(record, 'domain'), 'entry.domain')
  assert.equal(field(record, 'aliases'), 'aliases')
  assert.equal(field(record, 'explicit'), 'entry.explicit')
  assert.equal(field(record, 'added'), 'entry.added === true')
  assert.equal(field(record, 'competitorKey'), 'normalizeCompetitorDomain(entry.domain)')
  assert.equal(field(record, 'aliasNames'), 'usableBrandAliases(aliases).map(identityName)')
  assert.equal(field(record, 'domainNames'), 'domainIdentityNames(entry.domain)')
  const find = callback(binding(fn, 'conflictsFor'), ['index', 'alias', 'explicit'], site).statements
  assert.equal(find.length, 4)
  statement(local(find[0], 'conflicts'), '[]')
  statement(ret(find[3]), 'conflicts')
  const body = counted(find[1], 'other', '0', 'normalized')
  assert.equal(body.length, 8)
  const [self, entry, same, domain, direct, skip, alias, indirect] = body
  const omit = (stmt, fields) => {
    const test = expr(guard(stmt), fields)
    assert.ok(ts.isContinueStatement(stmt.thenStatement) && !stmt.thenStatement.label)
    return test
  }
  const byIndex = omit(self, { other: 'r.idx', index: 'idx' })
  statement(local(entry, 'entry'), 'normalized[other]!')
  const byDomain = omit(same, { 'entry.competitorKey': 'r.owner', 'normalized[index]!.competitorKey': 'owner' })
  const byList = omit(skip, { explicit: 'explicit', 'entry.explicit': 'r.stated' })

  function conflict(assign, guardStmt, id, names, viaDomain, pin = false) {
    assert.deepEqual(call(local(assign, id), 'overlappingName', 2).map(n => n.getText()), ['alias', names])
    statement(guard(guardStmt), id)
    let then = guardStmt.thenStatement
    if (viaDomain) {
      assert.equal(then.statements.length, 2)
      statement(then.statements[1], 'continue')
      then = then.statements[0]
    }
    const [obj] = method(then.expression, 'conflicts', 'push', 1)
    assert.equal(field(obj, 'name'), id)
    assert.equal(field(obj, 'domain'), pin ? 'pin.domain' : 'entry.domain')
    assert.equal(field(obj, 'added'), pin ? 'false' : 'entry.added')
    assert.equal(field(obj, 'viaDomain'), String(viaDomain))
    assert.equal(obj.properties.length, pin ? 5 : 4)
    if (pin) assert.equal(field(obj, 'pin'), 'pin.fields')
  }
  conflict(domain, direct, 'domainName', 'entry.domainNames', true)
  conflict(alias, indirect, 'aliasName', 'entry.aliasNames', false)
  const pins = find[2]
  assert.ok(ts.isForOfStatement(pins) && !pins.awaitModifier)
  statement(pins.initializer, 'const pin')
  statement(pins.expression, 'pins')
  const pin = pins.statement.statements
  assert.equal(pin.length, 3)
  const samePin = omit(pin[0], { 'pin.competitorKey': 'p.owner', 'normalized[index]!.competitorKey': 'owner' })
  conflict(pin[1], pin[2], 'pinName', 'pin.names', false, true)
  const project = callback(binding(fn, 'projectClaim'), ['alias'], site)
  statement(project, 'overlappingName(alias, projectNames)')
  const [map] = method(binding(fn, 'competitors'), 'normalized', 'map', 1)
  const statements = params(map, ['entry', 'index']).statements
  statement(local(statements[0], 'kept'), '[]')
  const each = statements[1]
  assert.ok(ts.isForOfStatement(each) && !each.awaitModifier)
  statement(each.initializer, 'const alias')
  statement(each.expression, 'entry.aliases')
  const checks = each.statement.statements
  assert.equal(checks.length, 4)
  statement(local(checks[0], 'name'), 'identityName(alias)')
  statement(checks[1], 'let rejection: CompetitorAliasRejection | null = null')
  statement(checks[2].expression, 'alias.length > COMPETITOR_ALIAS_MAX_LENGTH')
  statement(checks[2].elseStatement.expression, 'name.key.length < MIN_BRAND_ALIAS_KEY_LENGTH')
  const valid = checks[2].elseStatement.elseStatement.statements
  assert.equal(valid.length, 5)
  const [all, filter, stop, claim, decide] = valid
  statement(local(all, 'conflicts'), 'conflictsFor(index, name, entry.explicit)')
  const blocked = local(filter, 'blockedAdds')
  assert.ok(ts.isConditionalExpression(blocked))
  statement(blocked.whenTrue, '[]')
  const explicit = expr(blocked.condition, { 'entry.explicit': 'explicit' })
  const [predicate] = method(blocked.whenFalse, 'conflicts', 'filter', 1)
  const block = expr(callback(predicate, ['conflict'], site), {
    'conflict.viaDomain': '(kind == AliasDomain)', 'conflict.added': 'r.added',
  })
  statement(guard(stop), 'blockedAdds.length > 0')
  const steps = stop.thenStatement.statements
  assert.equal(steps.length, 3)
  assert.ok(ts.isForOfStatement(steps[0]) && !steps[0].awaitModifier)
  statement(steps[0].initializer, 'const conflict')
  statement(steps[0].expression, 'blockedAdds')
  assert.equal(steps[0].statement.statements.length, 1)
  const [rejection] = method(steps[0].statement.statements[0].expression, 'rejected', 'push', 1)
  assert.equal(field(rejection, 'domain'), 'conflict.domain')
  assert.equal(field(rejection, 'alias'), 'alias')
  assert.equal(field(rejection, 'reason'), "'claimed-by-alias'")
  assert.equal(field(rejection, 'conflictsWith'), 'entry.domain')
  statement(steps[1], 'kept.push(alias)')
  statement(steps[2], 'continue')
  statement(local(claim, 'claim'), 'projectClaim(name)')
  statement(decide.expression, 'claim')
  const checkReason = (branch, reason) => {
    assert.equal(branch.statements.length, 1)
    const assignment = branch.statements[0].expression
    assert.ok(ts.isBinaryExpression(assignment) && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    statement(assignment.left, 'rejection')
    assert.equal(field(assignment.right, 'reason'), reason)
  }
  checkReason(decide.thenStatement, "'project-brand'")
  const rest = decide.elseStatement.statements
  assert.equal(rest.length, 2)
  statement(local(rest[0], 'conflict'), 'conflicts.at(0)')
  statement(guard(rest[1]), 'conflict')
  checkReason(rest[1].thenStatement, "conflict.pin ? 'market-competitor' : 'other-competitor'")
  statement(checks[3].expression, 'rejection')
  statement(checks[3].thenStatement, '(entry.explicit ? rejected : dropped).push(rejection)')
  statement(checks[3].elseStatement, 'kept.push(alias)')
  return `
ghost function AliasKind(a: AliasKey, idx: int, owner: AliasKey, explicit: bool, r: AliasRow): AliasSource {
  if ${byIndex} || ${byDomain} then AliasNone
  else if AliasAny(a, r.domains) then AliasDomain
  else if ${byList} then AliasNone
  else if AliasAny(a, r.curated) then AliasCurated else AliasNone
}

ghost predicate AliasBlock(a: AliasKey, idx: int, owner: AliasKey, explicit: bool, r: AliasRow) {
  var kind := AliasKind(a, idx, owner, explicit, r);
  kind != AliasNone && !(${explicit}) && ${block}
}

ghost function AliasDecision(a: AliasKey, idx: int, owner: AliasKey, explicit: bool,
                             rows: seq<AliasRow>, pins: seq<AliasPin>, project: seq<AliasName>): AliasOutcome {
  if |AliasBlocked(a, idx, owner, explicit, rows)| > 0 then AliasRefuseAdd
  else if AliasAny(a, project) ||
          (exists r :: r in rows && AliasKind(a, idx, owner, explicit, r) != AliasNone) ||
          (exists p :: p in pins && !(${samePin}) && AliasAny(a, p.names))
       then (if explicit then AliasReject else AliasDrop)
  else AliasKeep
}
`
}

// Base eligibility and the final all-fresh check are separate. The matcher
// flags for the subject's own names are supplied by the real runtime matcher.
function automatic(fn, site) {
  const prepared = method(binding(fn, 'prepared'), 'entries', 'map', 1)[0]
  const setup = params(prepared, ['entry']).statements
  statement(local(setup[0], 'competitorKey'), 'normalizeCompetitorDomain(entry.domain)')
  assert.equal(setup.length, 2)
  const fields = ret(setup[1])
  assert.equal(fields.properties.length, 10)
  assert.ok(fields.properties.every(p => ts.isShorthandPropertyAssignment(p) || ts.isPropertyAssignment(p)))
  assert.equal(field(fields, 'competitorKey'), 'competitorKey')
  assert.equal(field(fields, 'domainNames'), 'domainIdentityNames(entry.domain)')
  assert.equal(field(fields, 'curatedNames'), 'usableBrandAliases(normalizeCompetitorAliases(entry.aliases)).map(identityName)')
  assert.equal(field(fields, 'blocked'), 'new Set(normalizeCompetitorAliases(entry.blockedAliases).map(brandKeyFromText))')
  const base = binding(fn, 'baseRejection')
  assert.ok(ts.isArrowFunction(base) && !base.modifiers?.length)
  site(base)
  assert.deepEqual(base.parameters.map(p => name(p.name)), ['index', 'alias', 'stored', 'minKeyLength'])
  statement(base.parameters[3].initializer, 'MIN_DOMAIN_BRAND_KEY_LENGTH')
  const statements = base.body.statements
  assert.equal(statements.length, 13)
  statement(local(statements[0], 'entry'), 'prepared[index]!')
  statement(local(statements[1], 'name'), 'identityName(alias)')
  const drop = local(statements[2], 'drop')
  assert.ok(ts.isArrowFunction(drop) && !drop.modifiers?.length)
  statement(drop.body, '({ domain: entry.domain, alias, reason, stored, ...extra })')
  const conditions = {
    'entry.blocked.has(name.key)': 'blocked',
    'textContainsAnyBrandAliasInAnyCase(alias, entry.ownNames)': 'own',
    'textContainsAnyBrandAliasInAnyCase(alias, entry.ownPinNames)': 'ownPin',
    stored: 'stored', claim: 'AliasAny(a, project)',
  }
  const dropIf = (stmt, reason, condition, arity = 1) => {
    const test = guard(stmt)
    const args = call(ret(stmt.thenStatement), 'drop', arity)
    assert.ok(ts.isStringLiteral(args[0]))
    assert.equal(args[0].text, reason)
    if (condition) statement(test, condition)
    else return expr(test, conditions)
  }
  dropIf(statements[3], 'too-long', 'alias.length > COMPETITOR_ALIAS_MAX_LENGTH')
  dropIf(statements[4], 'too-short', 'brandKeyLength(name.key) < minKeyLength')
  const tests = [
    dropIf(statements[5], 'blocked'),
    dropIf(statements[6], 'already-matched'),
    dropIf(statements[7], 'already-matched'),
    dropIf(statements[9], 'project-brand', undefined, 2),
  ]
  statement(local(statements[8], 'claim'), 'overlappingName(name, projectNames)')
  const others = counted(statements[10], 'other', '0', 'prepared')
  assert.equal(others.length, 4)
  statement(local(others[0], 'otherEntry'), 'prepared[other]!')
  statement(others[1].thenStatement, 'continue')
  const skip = expr(guard(others[1]), {
    other: 'r.idx', index: 'idx', 'otherEntry.competitorKey': 'r.owner', 'entry.competitorKey': 'owner',
  })
  statement(local(others[2], 'overlap'), 'overlappingName(name, otherEntry.domainNames) ?? overlappingName(name, otherEntry.curatedNames)')
  dropIf(others[3], 'other-competitor', 'overlap', 2)
  const each = statements[11]
  assert.ok(ts.isForOfStatement(each) && !each.awaitModifier)
  statement(each.initializer, 'const pin')
  statement(each.expression, 'pins')
  const pin = each.statement.statements
  assert.equal(pin.length, 3)
  statement(pin[0].thenStatement, 'continue')
  const samePin = expr(guard(pin[0]), { 'pin.competitorKey': 'p.owner', 'entry.competitorKey': 'owner' })
  statement(local(pin[1], 'overlap'), 'overlappingName(name, pin.names)')
  dropIf(pin[2], 'other-competitor', 'overlap', 2)
  assert.equal(ret(statements[12]).kind, ts.SyntaxKind.NullKeyword)

  const find = callback(binding(fn, 'otherAutoOverlap'), ['index', 'alias', 'names'], site)
  const [match] = method(find, 'names', 'find', 1)
  const clash = expr(callback(match, ['entry'], site), {
    'entry.index': 'y.idx', index: 'x.idx',
    'prepared[entry.index]!.competitorKey': 'y.owner', 'prepared[index]!.competitorKey': 'x.owner',
    'namesOverlap(alias, entry.name)': 'AliasOverlap(x.key, false, y.key, false, false, false)',
  })
  const [accept] = method(binding(fn, 'accepted'), 'fresh', 'filter', 1)
  const fresh = callback(accept, ['candidate'], site).statements
  assert.equal(fresh.length, 4)
  statement(local(fresh[0], 'conflict'), 'otherAutoOverlap(candidate.index, candidate.name, fresh)')
  const acceptIf = expr(guard(fresh[1]), { conflict: '(exists y :: y in xs && AliasAutoClash(x, y))' })
  assert.equal(ret(fresh[1].thenStatement).kind, ts.SyntaxKind.TrueKeyword)
  const [out] = method(fresh[2].expression, 'dropped', 'push', 1)
  assert.equal(field(out, 'reason'), "'other-competitor'")
  assert.equal(field(out, 'stored'), 'false')
  assert.equal(ret(fresh[3]).kind, ts.SyntaxKind.FalseKeyword)
  return `
ghost predicate AliasAutoEligible(a: AliasKey, idx: int, owner: AliasKey, stored: bool, blocked: bool,
                                  own: bool, ownPin: bool, project: seq<AliasName>,
                                  rows: seq<AliasRow>, pins: seq<AliasPin>) {
  !(${tests.join(' || ')} ||
    (exists r :: r in rows && !(${skip}) && (AliasAny(a, r.domains) || AliasAny(a, r.curated))) ||
    (exists p :: p in pins && !(${samePin}) && AliasAny(a, p.names)))
}

// Both candidate keys pass the domain floor, so short-name flags are dead.
ghost predicate AliasAutoClash(x: AliasFresh, y: AliasFresh) {
  ${clash}
}

ghost predicate AliasAccepted(x: AliasFresh, xs: seq<AliasFresh>) {
  ${acceptIf}
}
`
}

// Rows supply the actual JS trim, lowercase and brand-key projections. A
// second trim leaves the first two unchanged. A malformed stored record is
// a non-string projection. Curated and blocked inputs use the same fold.
function layers(fn, site) {
  const normalize = params(fn('normalizeCompetitorAliases'), ['aliases']).statements
  assert.equal(normalize.length, 5)
  statement(guard(normalize[0]), '!aliases || aliases.length === 0')
  statement(ret(normalize[0].thenStatement), '[]')
  statement(local(normalize[1], 'seen'), 'new Set<string>()')
  statement(local(normalize[2], 'result'), '[]')
  statement(ret(normalize[4]), 'result')
  const each = normalize[3]
  assert.ok(ts.isForOfStatement(each) && !each.awaitModifier)
  statement(each.initializer, 'const raw')
  statement(each.expression, 'aliases')
  const steps = each.statement.statements
  assert.equal(steps.length, 7)
  const ignore = [0, 2, 4].map(i => {
    statement(steps[i].thenStatement, 'continue')
    return expr(guard(steps[i]), {
      'typeof raw': 'r.isString', "'string'": 'true',
      trimmed: '(|r.trimmed| > 0)', 'seen.has(key)': '(r.folded in seen)',
    })
  })
  statement(local(steps[1], 'trimmed'), 'raw.trim()')
  statement(local(steps[3], 'key'), 'trimmed.toLowerCase()')
  statement(steps[5], 'seen.add(key)')
  statement(steps[6], 'result.push(trimmed)')

  const merge = params(fn('competitorIdentityAliases'), ['competitor']).statements
  assert.equal(merge.length, 5)
  statement(local(merge[0], 'curated'), 'normalizeCompetitorAliases(competitor.aliases)')
  const records = params(fn('storedAutoAliasRecords'), ['records']).statements
  assert.equal(records.length, 2)
  statement(guard(records[0]), '!Array.isArray(records)')
  statement(ret(records[0].thenStatement), '[]')
  const [check] = method(ret(records[1]), 'records', 'filter', 1)
  const valid = expr(callback(check, ['entry'], site), {
    'typeof asRecord(entry)?.name': 'r.isString', "'string'": 'true',
  })
  statement(local(merge[1], 'auto'), 'storedAutoAliasRecords(competitor.autoAliases).map(entry => entry.name)')
  statement(guard(merge[2]), 'auto.length === 0')
  statement(ret(merge[2].thenStatement), 'curated')
  statement(local(merge[3], 'blocked'), 'new Set(normalizeCompetitorAliases(competitor.blockedAliases).map(brandKeyFromText))')
  const [layers] = call(ret(merge[4]), 'normalizeCompetitorAliases', 1)
  assert.ok(ts.isArrayLiteralExpression(layers) && layers.elements.length === 2)
  const [first, last] = layers.elements
  statement(first, '...curated')
  assert.ok(ts.isSpreadElement(last))
  const [allowed] = method(last.expression, 'auto', 'filter', 1)
  const include = expr(callback(allowed, ['name'], site), { 'blocked.has(brandKeyFromText(name))': '(r.brand in blocked)' })
  const display = params(fn('competitorAutoAliasNames'), ['competitor']).statements
  assert.equal(display.length, 2)
  statement(local(display[0], 'curated'), 'new Set(normalizeCompetitorAliases(competitor.aliases).map(alias => alias.toLowerCase()))')
  const filter = ret(display[1])
  assert.ok(ts.isCallExpression(filter) && !filter.questionDotToken && filter.arguments.length === 1)
  statement(filter.expression, 'competitorIdentityAliases(competitor).filter')
  const show = expr(callback(filter.arguments[0], ['name'], site), { 'curated.has(name.toLowerCase())': 'AliasHasFold(curated, r.folded)' })
  return `
ghost function AliasUnique(xs: seq<AliasInput>, seen: set<AliasKey>): seq<AliasInput> {
  if |xs| == 0 then [] else
  var r := xs[0];
  if ${ignore.join(' || ')} then AliasUnique(xs[1..], seen)
  else [r] + AliasUnique(xs[1..], seen + {r.folded})
}

ghost function AliasAllowed(xs: seq<AliasInput>, blocked: set<AliasKey>): seq<AliasInput> {
  if |xs| == 0 then [] else
  var r := xs[0];
  (if ${valid} && ${include} then [r] else []) + AliasAllowed(xs[1..], blocked)
}

ghost function AliasMerge(manual: seq<AliasInput>, incoming: seq<AliasInput>, blocked: set<AliasKey>): seq<AliasInput> {
  var curated := AliasUnique(manual, {});
  if !(exists x :: x in incoming && x.isString) then curated
  else AliasUnique(curated + AliasAllowed(incoming, blocked), {})
}

ghost function AliasDisplayed(xs: seq<AliasInput>, curated: seq<AliasInput>): seq<AliasInput> {
  if |xs| == 0 then [] else
  var r := xs[0];
  (if ${show} then [r] else []) + AliasDisplayed(xs[1..], curated)
}
`
}

function extract() {
  const sites = []
  let code = ''
  for (const { tree, rule: { file } } of proofSources([{ file: reader }, { file: planner }])) {
    const site = node => sites.push({ file, start: node.getStart(tree) })
    function fn(id, track = true) {
      assert.equal(declarations(tree).get(id), 1, id)
      const node = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === id)
      assert.ok(node, id)
      if (track) site(node)
      return node
    }
    if (file === reader) code += readLoop(fn, tree)
    else {
      imported(tree, './answer-visibility.js', 'MIN_BRAND_ALIAS_KEY_LENGTH', 'MIN_DOMAIN_BRAND_KEY_LENGTH')
      imported(tree, './brand-matching.js', 'brandKeyFromText', 'brandKeyLength', 'brandWords', 'textContainsAnyBrandAliasInAnyCase')
      imported(tree, './record.js', 'asRecord')
      assert.equal(MIN_DOMAIN_BRAND_KEY_LENGTH, 4)
      code += layers(fn, site)
      code += overlap(fn, site)
      code += manual(fn('planCompetitorAliases', false), site)
      code += automatic(fn('planCompetitorAutoAliases', false), site)
    }
  }
  return { sites, code }
}

export function aliasSites() {
  return extract().sites
}

export function aliasProof() {
  return extract().code + readFileSync(new URL('./alias-conflict.dfy', import.meta.url), 'utf8')
}
