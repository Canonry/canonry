// A source owner is selected across the cited URL, parsed community/profile
// keys and an optional channel lookup. URL parsing and case conversion are
// runtime primitives. Lowercased values are arbitrary symbols in the proof.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { CitedSocialOwners } from '../../packages/contracts/src/cited-social.ts'
import { SOCIAL_PLATFORM_DEFINITIONS } from '../../packages/contracts/src/social-platform.ts'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, method, name } from './syntax.mjs'

const file = 'packages/contracts/src/cited-social.ts'
export const socialLemmas = ['SocialBoundary', 'MostSpecificSource']

function returns(n) {
  assert.ok(ts.isReturnStatement(n) && n.expression)
  return n.expression
}

function fields(node, keys) {
  assert.ok(ts.isObjectLiteralExpression(node))
  const pairs = node.properties.map(p => {
    assert.ok(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer))
    return [name(p.name), p.initializer ?? p.name]
  })
  assert.deepEqual(pairs.map(([k]) => k).sort(), keys.toSorted())
  return Object.fromEntries(pairs)
}

function guard(n) {
  assert.ok(ts.isIfStatement(n) && !n.elseStatement)
  return n.expression
}

function condition(n, leaf, dafny = false) {
  const read = part => condition(part, leaf, dafny)
  if (ts.isParenthesizedExpression(n)) return read(n.expression)
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) return (dafny ? '!(' : '(not ') + read(n.operand) + ')'
  if (ts.isBinaryExpression(n)) {
    const op = n.operatorToken.getText()
    if (op === '&&' || op === '||') return dafny ? '(' + read(n.left) + ' ' + op + ' ' + read(n.right) + ')'
      : '(' + (op === '&&' ? 'and' : 'or') + ' ' + read(n.left) + ' ' + read(n.right) + ')'
  }
  return leaf(n)
}

// Equality and startsWith only inspect UTF-16 code units. Model each unit
// by one Dafny character. Lowercase comparisons neither fold nor truncate
// the query unless the stored pattern is a legacy lowercase key.
function coverage(fn) {
  const [pattern, key] = fn.parameters.map(p => name(p.name))
  function term(n) {
    if (ts.isIdentifier(n)) {
      assert.ok(n.text === pattern || n.text === key)
      return n.text === pattern ? 'p' : 'k'
    }
    if (ts.isTemplateExpression(n)) {
      assert.equal(n.head.text, '')
      assert.equal(n.templateSpans.length, 1)
      const [part] = n.templateSpans
      assert.ok(['/', '?'].includes(part.literal.text))
      return '(' + term(part.expression) + ' + ' + JSON.stringify(part.literal.text) + ')'
    }
    if (ts.isBinaryExpression(n)) {
      assert.equal(n.operatorToken.getText(), '===')
      return '(' + term(n.left) + ' == ' + term(n.right) + ')'
    }
    if (n.kind === ts.SyntaxKind.TrueKeyword) return 'true'
    assert.ok(ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression))
    const target = name(n.expression.expression)
    const member = name(n.expression.name)
    const obj = term(n.expression.expression)
    if (member === 'toLowerCase') {
      method(n, target, member, 0)
      return obj === 'p' ? 'lowerP' : 'lowerK'
    }
    const [input] = method(n, target, member, 1)
    if (member === 'includes') {
      assert.ok(ts.isStringLiteral(input) && input.text === '?')
      return "('?' in " + obj + ')'
    }
    assert.equal(member, 'startsWith')
    return '(' + term(input) + ' <= ' + obj + ')'
  }
  const [early, query, rest] = fn.body.statements
  assert.equal(fn.body.statements.length, 3)
  const read = n => condition(n, term, true)
  const ite = (n, rest) => 'if ' + read(guard(n)) + ' then ' + read(returns(n.thenStatement)) + ' else ' + rest
  return ite(early, ite(query, read(returns(rest))))
}

function selection(fn, add) {
  const [rules, keys] = fn.parameters.map(p => name(p.name))
  const [init, loop, end] = fn.body.statements
  assert.equal(fn.body.statements.length, 3)
  assert.ok(ts.isVariableStatement(init) && (init.declarationList.flags & ts.NodeFlags.Let))
  assert.equal(init.declarationList.declarations.length, 1)
  const [variable] = init.declarationList.declarations
  const best = name(variable.name)
  assert.equal(variable.initializer.kind, ts.SyntaxKind.NullKeyword)
  assert.equal(name(returns(end)), best)
  assert.ok(ts.isForOfStatement(loop) && !loop.awaitModifier && name(loop.expression) === rules)
  assert.equal(loop.initializer.declarations.length, 1)
  const item = name(loop.initializer.declarations[0].name)
  assert.equal(new Set([rules, keys, best, item]).size, 4)
  const [skip, take] = loop.statement.statements
  assert.equal(loop.statement.statements.length, 2)
  const gate = guard(skip)
  assert.ok(ts.isContinueStatement(skip.thenStatement) && !skip.thenStatement.label)
  assert.ok(ts.isBinaryExpression(gate) && name(gate.left) === best && gate.operatorToken.getText() === '&&')
  const compare = gate.right
  assert.ok(ts.isBinaryExpression(compare))
  const op = compare.operatorToken.getText()
  assert.ok(['<', '<=', '>', '>='].includes(op))
  assert.equal(compare.left.getText(), item + '.pattern.length')
  assert.equal(compare.right.getText(), best + '.pattern.length')
  const [some] = method(guard(take), keys, 'some', 1)
  assert.ok(ts.isArrowFunction(some) && !some.modifiers?.length && some.parameters.length === 1)
  add(some)
  const [param] = some.parameters
  assert.ok(!param.dotDotDotToken && !param.initializer && name(param.name) !== item)
  const [input, key] = call(some.body, 'sourceOwnerPatternCovers', 2)
  assert.equal(input.getText(), item + '.pattern')
  assert.equal(name(key), name(param.name))
  const write = take.thenStatement
  assert.ok(ts.isExpressionStatement(write) && ts.isBinaryExpression(write.expression))
  assert.equal(write.expression.operatorToken.getText(), '=')
  assert.equal(name(write.expression.left), best)
  assert.equal(name(write.expression.right), item)
  return readFileSync(new URL('./social-identity.dfy', import.meta.url), 'utf8').replace('@SKIP@', op)
}

function resolve(fn) {
  const [ref, rules, account] = fn.parameters.map(p => name(p.name))
  assert.equal(fn.parameters[2].initializer.kind, ts.SyntaxKind.NullKeyword)
  const [combine, select, hit, miss] = fn.body.statements
  assert.equal(fn.body.statements.length, 4)
  const [keys, append] = declaration(combine)
  const [winner, choose] = declaration(select)
  const [list, lookup] = call(choose, 'matchSourceOwner', 2)
  assert.equal(name(list), rules)
  assert.ok(ts.isArrayLiteralExpression(lookup) && lookup.elements.length === 2)
  const [primary, extras] = lookup.elements
  assert.equal(call(primary, 'citedSourceKey', 1)[0].getText(), ref + '.url')
  assert.ok(ts.isSpreadElement(extras) && name(extras.expression) === keys)
  assert.equal(name(guard(hit)), winner)
  const matched = fields(returns(hit.thenStatement), ['owner', 'rule'])
  assert.equal(name(matched.rule), winner)
  assert.equal(matched.owner.getText(), winner + '.owner')
  const fallback = fields(returns(miss), ['owner', 'rule'])
  assert.equal(fallback.rule.kind, ts.SyntaxKind.NullKeyword)
  assert.ok(ts.isConditionalExpression(append) && ts.isConditionalExpression(fallback.owner))
  const original = ref + '.ownerKeys'
  const wants = condition(append.condition, n => {
    if (ts.isIdentifier(n) && n.text === account) return 'hasAccount'
    assert.ok(ts.isCallExpression(n) && !n.questionDotToken && n.expression.getText() === original + '.includes')
    assert.deepEqual(n.arguments.map(name), [account])
    return 'duplicate'
  })
  function size(group) {
    if (group.getText() === original) return 'count'
    assert.ok(ts.isArrayLiteralExpression(group) && group.elements.length === 2)
    const [before, extra] = group.elements
    assert.ok(ts.isSpreadElement(before) && before.expression.getText() === original && name(extra) === account)
    return '(+ count 1)'
  }
  const combined = '(ite ' + wants + ' ' + size(append.whenTrue) + ' ' + size(append.whenFalse) + ')'
  const { condition: test, whenTrue, whenFalse } = fallback.owner
  assert.ok(ts.isBinaryExpression(test) && test.left.getText() === keys + '.length' && ts.isNumericLiteral(test.right))
  assert.match(test.right.text, /^\d$/)
  const op = test.operatorToken.getText()
  assert.ok(['<', '<=', '>', '>='].includes(op))
  const role = n => {
    assert.ok(ts.isPropertyAccessExpression(n) && name(n.expression) === 'CitedSocialOwners')
    return JSON.stringify(CitedSocialOwners[name(n.name)])
  }
  const variables = { count: 'Int', hasAccount: 'Bool', duplicate: 'Bool' }
  return [
    { name: 'social owner lookup adds a missing channel exactly once', variables,
      actual: combined, expected: '(+ count (ite (and hasAccount (not duplicate)) 1 0))' },
    { name: 'social ownership without a covering rule', variables,
      actual: '(=> (and (>= count 0) (=> duplicate (> count 0))) (= ' +
        '(ite (' + op + ' ' + combined + ' ' + test.right.text + ') ' + role(whenTrue) + ' ' + role(whenFalse) + ')' +
        ' (ite (or hasAccount (> count 0)) "other" "unknown")))', expected: 'true' },
  ]
}

// Identity signatures describe the source of each group key and display
// name, not the actual segment values. The key projection is case folded.
// Empty stands for a missing segment after split/filter. Handle validity,
// vocabulary and lowercasing are independent of the other inputs.
const choose = (test, yes, no) => '(ite ' + test + ' ' + yes + ' ' + no + ')'
const present = term => '(distinct ' + term + ' "")'
const is = (slot, ...values) => '(or ' + values.map(v => '(= ' + slot + ' "' + v + '")').join(' ') + ')'
const profile = '(and at (> size 1))'
const named = '(and (distinct a "") valid (not reserved))'
const item = (when, kind) => choose('(and ' + present('c') + ' ' + when + ')', '"' + kind + '"', '"account"')
const post = (value) => item(is('b', value), 'post')
const movie = slot => is(slot, 'reel', 'reels', 'tv')
const ig = (slot, fallback) => choose(is(slot, 'p'), '"post"', choose(movie(slot), '"video"', fallback))
const comments = '(and (= c "comments") (distinct d ""))'

// Each row gives the guard for a group, its identity and the kind within
// the group. The catchall is an unattributed page. Precedence matters when
// a platform reserves an otherwise valid account name.
const routes = {
  reddit: [
    ['(and (= a "r") (distinct b ""))', 'community r/$b r/$lowerB', choose(comments, '"thread"', '"community"')],
    ['(and ' + is('a', 'u', 'user') + ' (distinct b ""))', 'account user/$b u/$b', choose(comments, '"thread"', '"account"')],
    ['(and (= a "comments") (distinct b ""))', '', '"thread"'],
  ],
  youtube: [
    ['(and (= a "watch") videoId)', '', '"video"'],
    [profile, 'account $a $a', '"account"'],
    ['(and ' + is('a', 'user', 'channel', 'c') + ' (distinct b ""))', 'account $a/$b $b', '"account"'],
    ['(and (= a "post") (distinct b ""))', '', '"post"'],
  ],
  tiktok: [[profile, 'account $a $a', choose('(and (= b "photo") (distinct c ""))', '"post"', item(is('b', 'video'), 'video'))]],
  threads: [[profile, 'account $a $a', post('post')]],
  x: [[named, 'account $a @$a', post('status')]],
  instagram: [
    [is('a', 'reel', 'reels', 'tv', 'p'), '', choose(present('b'), ig('a', '"page"'), '"page"')],
    [named, 'account $a @$a', choose(present('c'), ig('b', '"account"'), '"account"')],
  ],
  facebook: [
    ['(and (distinct a "") (= first "groups") (distinct b ""))', 'community groups/$b $b',
      choose('(and ' + is('c', 'posts', 'permalink') + ' (distinct d ""))', '"post"', '"community"')],
    ['(and (distinct a "") ' + is('first', 'people', 'pages') + ' (distinct b "") (distinct c ""))', 'account $first/$b/$c $b', '"account"'],
    ['(and (distinct a "") ' + is('first', 'watch', 'reel') + ')', '', '"video"'],
    [named, 'account $a $a', choose('(and (distinct c "") ' + is('b', 'photos', 'posts') + ')', '"post"', item(is('b', 'videos', 'reels'), 'video'))],
  ],
  linkedin: [
    ['(and ' + is('a', 'school', 'showcase', 'company', 'in') + ' (distinct b ""))', 'account $a/$b $b', '"account"'],
    ['(and (= a "posts") (distinct b "") author)', 'company+member', '"post"'],
    ['(or (and ' + is('a', 'posts', 'pulse') + ' (distinct b "")) (and (= a "feed") (= b "update")))', '', '"post"'],
  ],
}

function constant(tree, id) {
  assert.equal(declarations(tree).get(id), 1, id)
  const statement = tree.statements.find(s => ts.isVariableStatement(s) && s.declarationList.declarations[0].name.text === id)
  return declaration(statement)[1]
}

function literal(node) {
  assert.ok(ts.isStringLiteral(node))
  return node.text
}

function template(n) {
  if (ts.isIdentifier(n)) return '$' + n.text
  assert.ok(ts.isTemplateExpression(n) && !n.head.text.includes('$'))
  return n.head.text + n.templateSpans.map(part => {
    assert.ok(!part.literal.text.includes('$'))
    const slot = part.expression
    if (ts.isIdentifier(slot)) return '$' + name(slot) + part.literal.text
    method(slot, 'b', 'toLowerCase', 0)
    return '$lowerB' + part.literal.text
  }).join('')
}

function parser(fn, platform, facebookItems, add) {
  assert.ok(ts.isArrowFunction(fn) && !fn.modifiers?.length)
  add(fn)
  const [params, url] = fn.parameters
  assert.equal(fn.parameters.length, platform === 'youtube' ? 2 : 1)
  if (url) assert.ok(name(url.name) === 'url' && !url.initializer && !url.dotDotDotToken)
  assert.ok(ts.isArrayBindingPattern(params.name) && !params.initializer && !params.dotDotDotToken)
  const slots = params.name.elements.map(element => {
    assert.ok(!element.dotDotDotToken && !element.initializer && !element.propertyName)
    return name(element.name)
  })
  assert.deepEqual(slots, ['a', 'b', 'c', 'd'].slice(0, slots.length))
  const env = new Map(slots.map(k => [k, k]))
  let community
  const variable = n => {
    assert.ok(env.has(name(n)))
    return env.get(name(n))
  }
  const test = n => condition(n, atom)
  function atom(n) {
    if (ts.isIdentifier(n)) return present(variable(n))
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.getText()
      if (op === '===') {
        const value = literal(n.right)
        assert.match(value, /^[a-z]+$/)
        return '(= ' + variable(n.left) + ' "' + value + '")'
      }
      assert.ok(['>', '<'].includes(op) && n.left.getText() === 'a.length' && ts.isNumericLiteral(n.right))
      assert.match(n.right.text, /^\d$/)
      return '(' + op + ' size ' + n.right.text + ')'
    }
    assert.ok(ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && !n.questionDotToken)
    const target = n.expression.expression
    assert.equal(n.arguments.length, 1)
    const [input] = n.arguments
    if (n.expression.name.text === 'startsWith') {
      assert.ok(n.expression.questionDotToken && variable(target) === 'a' && literal(input) === '@')
      return 'at'
    }
    if (n.expression.name.text === 'test') {
      assert.equal(target.getText(), platform === 'x' ? '/^\\w{1,15}$/' : 'HANDLE')
      assert.equal(variable(input), 'a')
      return 'valid'
    }
    assert.equal(n.expression.name.text, 'has')
    if (platform === 'youtube') {
      assert.equal(target.getText(), 'url.searchParams')
      assert.equal(literal(input), 'v')
      return 'videoId'
    }
    assert.equal(name(target), platform.toUpperCase() + '_RESERVED')
    if (platform === 'facebook') assert.equal(variable(input), 'first')
    else method(input, 'a', 'toLowerCase', 0)
    return 'reserved'
  }
  function kind(n) {
    if (ts.isStringLiteral(n)) {
      assert.match(n.text, /^[a-z]+$/)
      return JSON.stringify(n.text)
    }
    if (ts.isIdentifier(n)) return variable(n)
    if (n.kind === ts.SyntaxKind.NullKeyword) return '""'
    if (ts.isConditionalExpression(n)) return choose(test(n.condition), kind(n.whenTrue), kind(n.whenFalse))
    assert.equal(platform, 'facebook')
    assert.ok(ts.isBinaryExpression(n) && n.operatorToken.getText() === '||')
    assert.ok(ts.isParenthesizedExpression(n.left))
    const lookup = n.left.expression
    assert.ok(ts.isBinaryExpression(lookup) && lookup.operatorToken.getText() === '&&')
    const [table, key] = call(lookup.right, 'ownValue', 2)
    assert.equal(name(table), 'FACEBOOK_ITEMS')
    const fallback = kind(n.right)
    const select = Object.entries(facebookItems).reduce((result, [k, v]) =>
      choose(is(variable(key), k), kind(v), result), fallback)
    return choose(test(lookup.left), select, fallback)
  }
  function group(node) {
    const [site, key, label] = call(node, 'group', 3)
    assert.equal(literal(site), platform)
    return template(key) + ' ' + template(label)
  }
  function output(n) {
    if (ts.isConditionalExpression(n)) return choose(test(n.condition), output(n.whenTrue), output(n.whenFalse))
    if (ts.isCallExpression(n)) {
      const [which, account] = call(n, 'owned', 2)
      return encode('account ' + group(account), kind(which))
    }
    assert.ok(ts.isObjectLiteralExpression(n))
    if (!n.properties.length) return encode('', '"page"')
    if (n.properties.length === 1) return encode('', kind(fields(n, ['kind']).kind))
    if (community) {
      const data = fields(n, ['kind', 'community', 'ownerKeys'])
      assert.equal(name(data.community), 'community')
      assert.equal(data.ownerKeys.getText(), '[community.key]')
      return encode('community ' + community, kind(data.kind))
    }
    const data = fields(n, ['kind', 'ownerKeys'])
    const keys = data.ownerKeys
    assert.ok(ts.isConditionalExpression(keys) && env.get(name(keys.condition)) === 'author')
    assert.deepEqual(keys.whenTrue.elements.map(template), ['linkedin.com/company/$author', 'linkedin.com/in/$author'])
    assert.equal(keys.whenFalse.getText(), '[]')
    return choose('author', encode('company+member', kind(data.kind)), encode('', kind(data.kind)))
  }
  function block(steps) {
    const [stmt, ...tail] = steps
    if (ts.isReturnStatement(stmt)) {
      assert.equal(tail.length, 0)
      return output(stmt.expression)
    }
    if (ts.isIfStatement(stmt)) {
      const check = test(guard(stmt))
      const branch = stmt.thenStatement
      const yes = block(ts.isBlock(branch) ? branch.statements : [branch])
      community = undefined
      return choose(check, yes, block(tail))
    }
    const [key, value] = declaration(stmt)
    assert.ok(!env.has(key))
    if (key === 'community') community = group(value)
    else if (key === 'first') {
      method(value, 'a', 'toLowerCase', 0)
      env.set(key, 'first')
    } else if (key === 'author') {
      assert.ok(ts.isConditionalExpression(value))
      assert.equal(literal(method(value.condition, 'b', 'includes', 1)[0]), '_')
      assert.equal(value.whenTrue.getText(), "b.split('_')[0]!.toLowerCase()")
      assert.equal(literal(value.whenFalse), '')
      env.set(key, 'author')
    } else if (key === 'itemKind') {
      assert.ok(ts.isArrowFunction(value) && !value.modifiers?.length && value.parameters.length === 1)
      add(value)
      env.set(key, value)
    } else {
      assert.ok(['direct', 'nested'].includes(key))
      const [segment] = call(value, 'itemKind', 1)
      const itemKind = env.get('itemKind')
      const [input] = itemKind.parameters
      assert.ok(!input.initializer && !input.dotDotDotToken && !env.has(name(input.name)))
      env.set(name(input.name), variable(segment))
      env.set(key, kind(itemKind.body))
      env.delete(name(input.name))
    }
    return block(tail)
  }
  const encode = (role, item) => '(str.++ ' + JSON.stringify(role + ':') + ' ' + item + ')'
  return {
    name: 'social account and community attribution for ' + platform,
    variables: { ...Object.fromEntries(slots.map(k => [k, 'String'])), first: 'String', size: 'Int',
      valid: 'Bool', reserved: 'Bool', at: 'Bool', videoId: 'Bool', author: 'Bool' },
    actual: block(fn.body.statements),
    expected: routes[platform].reduceRight((other, [when, role, item]) => choose(when, encode(role, item), other), encode('', '"page"')),
  }
}

// For any canonical URL result and host decision, dispatch exactly once
// for a supported main-site path. Unrecognized paths retain the page.
function dispatch(tree, fn) {
  imported(tree, './citation-urls.js', 'canonicalCitedUrl')
  const [input, invalid, parse, host, nonSocial, init, lookup, end] = fn.body.statements
  assert.equal(fn.body.statements.length, 8)
  const [url, canonical] = declaration(input)
  assert.equal(name(call(canonical, 'canonicalCitedUrl', 1)[0]), name(fn.parameters[0].name))
  const [parsed, ctor] = declaration(parse)
  assert.ok(ts.isNewExpression(ctor) && name(ctor.expression) === 'URL')
  assert.deepEqual(ctor.arguments.map(name), [url])
  const [site, identify] = declaration(host)
  assert.equal(call(identify, 'socialPlatformOfHost', 1)[0].getText(), parsed + '.hostname')
  const [ref, fallback] = declaration(init)
  const data = fields(fallback, ['platform', 'kind', 'url', 'community', 'account', 'ownerKeys'])
  assert.equal(data.platform.getText(), site + '.platform')
  assert.equal(literal(data.kind), 'page')
  assert.equal(name(data.url), url)
  for (const field of [data.community, data.account]) assert.equal(field.kind, ts.SyntaxKind.NullKeyword)
  assert.ok(ts.isArrayLiteralExpression(data.ownerKeys) && !data.ownerKeys.elements.length)
  const [parser, select] = declaration(lookup)
  assert.ok(ts.isConditionalExpression(select))
  const table = n => {
    if (ts.isIdentifier(n) && name(n) === 'undefined') return 'false'
    assert.ok(ts.isElementAccessExpression(n) && !n.questionDotToken && name(n.expression) === 'PATH_PARSERS')
    assert.equal(n.argumentExpression.getText(), site + '.platform')
    return 'supported'
  }
  const result = returns(end)
  assert.ok(ts.isConditionalExpression(result))
  assert.equal(name(result.whenFalse), ref)
  assert.ok(ts.isObjectLiteralExpression(result.whenTrue) && result.whenTrue.properties.length === 2)
  const [base, override] = result.whenTrue.properties
  assert.ok(ts.isSpreadAssignment(base) && name(base.expression) === ref && ts.isSpreadAssignment(override))
  const [segments, obj] = call(override.expression, parser, 2)
  assert.equal(name(obj), parsed)
  assert.ok(ts.isCallExpression(segments) && !segments.questionDotToken)
  assert.deepEqual(segments.arguments.map(name), ['Boolean'])
  const filter = segments.expression
  assert.ok(ts.isPropertyAccessExpression(filter) && !filter.questionDotToken && name(filter.name) === 'filter')
  const split = filter.expression
  assert.ok(ts.isCallExpression(split) && !split.questionDotToken && split.expression.getText() === parsed + '.pathname.split')
  assert.deepEqual(split.arguments.map(literal), ['/'])
  for (const stop of [invalid, nonSocial]) assert.equal(returns(stop.thenStatement).kind, ts.SyntaxKind.NullKeyword)
  const read = (expr, id, value) => condition(expr, n => {
    assert.equal(n.getText(), id)
    return value
  })
  const found = choose(read(select.condition, site + '.mainSite', 'main'), table(select.whenTrue), table(select.whenFalse))
  return {
    name: 'cited social URLs dispatch only supported main-site paths',
    variables: { canonical: 'Bool', known: 'Bool', main: 'Bool', supported: 'Bool' },
    actual: choose(read(guard(invalid), url, 'canonical'), '0', choose(read(guard(nonSocial), site, 'known'), '0',
      choose(read(result.condition, parser, found), '2', '1'))),
    expected: '(ite (and canonical known) (ite (and main supported) 2 1) 0)',
  }
}

// find/some range over the disjoint platform definitions and their domains.
// Prove both callbacks pointwise. A site suffix needs a literal dot and
// the whole prefix before that dot must be a mirror or a country label.
function hosts(tree, fn, add) {
  const host = name(fn.parameters[0].name)
  const [skip, find, miss, check, end] = fn.body.statements
  assert.equal(fn.body.statements.length, 5)
  for (const stmt of [skip, miss]) assert.equal(returns(stmt.thenStatement).kind, ts.SyntaxKind.NullKeyword)
  const outbound = constant(tree, 'OUTBOUND_SHORT_LINK_HOSTS')
  assert.ok(ts.isNewExpression(outbound) && name(outbound.expression) === 'Set' && outbound.arguments.length === 1)
  assert.deepEqual(outbound.arguments[0].elements.map(literal).sort(), ['lnkd.in', 't.co'])
  assert.equal(declarations(tree).get('SOCIAL_MIRROR_SUBDOMAINS'), 1)
  function callback(callNode, receiver, op) {
    assert.ok(ts.isCallExpression(callNode) && !callNode.questionDotToken && callNode.arguments.length === 1)
    const prop = callNode.expression
    assert.ok(ts.isPropertyAccessExpression(prop) && !prop.questionDotToken && name(prop.name) === op)
    assert.equal(prop.expression.getText(), receiver)
    const cb = callNode.arguments[0]
    assert.ok(ts.isArrowFunction(cb) && !cb.modifiers?.length && cb.parameters.length === 1)
    const [p] = cb.parameters
    assert.ok(!p.dotDotDotToken && !p.initializer && name(p.name) !== host)
    add(cb)
    return [name(p.name), cb.body]
  }
  const [platform, selection] = declaration(find)
  assert.ok(ts.isPropertyAccessExpression(selection) && selection.questionDotToken && name(selection.name) === 'platform')
  const [definition, some] = callback(selection.expression, 'SOCIAL_PLATFORM_DEFINITIONS', 'find')
  const [domain, member] = callback(some, definition + '.domains', 'some')
  const [mainSite, sites] = declaration(check)
  const result = fields(returns(end), ['mainSite', 'platform'])
  assert.equal(name(result.platform), platform)
  assert.equal(name(result.mainSite), mainSite)
  const [site, body] = callback(sites, 'SOCIAL_SITE_HOSTS[' + platform + ']', 'some')
  const [exact, absent, strip, test] = body.statements
  assert.equal(body.statements.length, 4)
  const [sub, slice] = declaration(strip)
  assert.deepEqual(method(slice, host, 'slice', 2).map(n => n.getText()), ['0', '-' + site + '.length - 1'])
  const matches = (key, node) => condition(node, n => {
    if (ts.isBinaryExpression(n)) {
      assert.equal(n.operatorToken.getText(), '===')
      assert.deepEqual([name(n.left), name(n.right)], [host, key])
      return 'exact'
    }
    const [suffix] = method(n, host, 'endsWith', 1)
    assert.equal(template(suffix), '.$' + key)
    return 'child'
  })
  const allowed = condition(returns(test), n => {
    if (n.getText() === '/^[a-z]{2}$/.test(' + sub + ')') return 'country'
    assert.equal(name(method(n, 'SOCIAL_MIRROR_SUBDOMAINS', 'has', 1)[0]), sub)
    return 'mirror'
  })
  const done = n => {
    const value = returns(n.thenStatement)
    assert.ok(value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword)
    return value.getText()
  }
  const removed = condition(guard(skip), n => {
    assert.equal(name(method(n, 'OUTBOUND_SHORT_LINK_HOSTS', 'has', 1)[0]), host)
    return 'outbound'
  })
  const missing = condition(guard(miss), n => {
    assert.equal(name(n), platform)
    return 'known'
  })
  return [
    { name: 'platform lookup excludes outbound redirects and unknown domains',
      variables: { outbound: 'Bool', known: 'Bool' }, actual: choose(removed, 'false', choose(missing, 'false', 'true')),
      expected: '(and known (not outbound))' },
    { name: 'social domain exact or dot-separated suffix',
      variables: { exact: 'Bool', child: 'Bool' }, actual: matches(domain, member), expected: '(or exact child)' },
    { name: 'only country and mirror subdomains share attribution keys',
      variables: { exact: 'Bool', child: 'Bool', mirror: 'Bool', country: 'Bool' },
      actual: choose(matches(site, guard(exact)), done(exact), choose(matches(site, guard(absent)), done(absent), allowed)),
      expected: '(or exact (and child (or mirror country)))' },
  ]
}

function paths(tree, fn, add) {
  imported(tree, './record.js', 'ownValue')
  imported(tree, './social-platform.js', 'SOCIAL_PLATFORM_DEFINITIONS')
  const hosts = fields(constant(tree, 'SOCIAL_SITE_HOSTS'), SOCIAL_PLATFORM_DEFINITIONS.map(d => d.platform))
  for (const { platform, domains } of SOCIAL_PLATFORM_DEFINITIONS) {
    assert.ok(ts.isArrayLiteralExpression(hosts[platform]))
    const sites = hosts[platform].elements.map(literal)
    assert.ok(sites.length && sites.every(site => domains.includes(site)), platform)
    if (Object.hasOwn(routes, platform)) assert.equal(sites[0], platform + '.com')
    for (const domain of domains) {
      // A find over disjoint domains cannot attribute a page to the wrong platform.
      const matches = SOCIAL_PLATFORM_DEFINITIONS.filter(d => d.domains.some(s => s === domain || domain.endsWith('.' + s)))
      assert.deepEqual(matches.map(d => d.platform), [platform])
    }
  }
  assert.equal(constant(tree, 'HANDLE').getText(), '/^[\\w.-]{1,60}$/')
  const group = fn('group', 3)
  assert.equal(group.body.statements.length, 1)
  assert.deepEqual(group.parameters.map(p => name(p.name)), ['platform', 'path', 'name'])
  const parts = fields(returns(group.body.statements[0]), ['key', 'name'])
  assert.equal(name(parts.name), 'name')
  assert.ok(ts.isTemplateExpression(parts.key))
  assert.deepEqual(parts.key.templateSpans.map(s => s.expression.getText()), ['SOCIAL_SITE_HOSTS[platform][0]!', 'path.toLowerCase()'])
  assert.deepEqual(parts.key.templateSpans.map(s => s.literal.text), ['/', ''])
  assert.equal(parts.key.head.text, '')
  const owned = fn('owned', 2)
  assert.equal(owned.body.statements.length, 1)
  const data = fields(returns(owned.body.statements[0]), ['kind', 'account', 'ownerKeys'])
  assert.deepEqual(owned.parameters.map(p => name(p.name)), [name(data.kind), name(data.account)])
  assert.equal(data.ownerKeys.getText(), '[' + name(data.account) + '.key]')
  const facebookItems = fields(constant(tree, 'FACEBOOK_ITEMS'), ['posts', 'photos', 'videos', 'reels'])
  const parsers = fields(constant(tree, 'PATH_PARSERS'), Object.keys(routes))
  return Object.entries(parsers).map(([platform, closure]) => parser(closure, platform, facebookItems, add))
}

function model() {
  for (const { tree } of proofSources([{ file }])) {
    const sites = []
    const add = fn => sites.push({ file, start: fn.getStart() })
    const bindings = declarations(tree)
    for (const id of ['CitedSocialOwners', 'citedSourceKey', 'INSTAGRAM_RESERVED', 'X_RESERVED', 'FACEBOOK_RESERVED']) {
      assert.equal(bindings.get(id), 1, id)
    }
    for (const id of ['undefined', 'URL', 'Boolean', 'Set']) assert.ok(!bindings.has(id), id)
    function fn(id, arity) {
      assert.equal(bindings.get(id), 1, id)
      const body = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === id)
      assert.ok(!body.asteriskToken && !body.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
      assert.equal(body.parameters.length, arity)
      body.parameters.forEach((p, i) => assert.ok(!p.dotDotDotToken && (!p.initializer || id === 'resolveCitedSocialOwner' && i === 2)))
      add(body)
      return body
    }
    const claims = resolve(fn('resolveCitedSocialOwner', 3))
    claims.push(...hosts(tree, fn('socialPlatformOfHost', 1), add))
    claims.push(dispatch(tree, fn('parseCitedSocialUrl', 1)), ...paths(tree, fn, add))
    const proof = selection(fn('matchSourceOwner', 2), add).replace('@COVERS@', coverage(fn('sourceOwnerPatternCovers', 2)))
    return { sites, claims, proof }
  }
}

export const socialProof = () => model().proof
export const socialSites = () => model().sites
export const socialClaims = () => model().claims
