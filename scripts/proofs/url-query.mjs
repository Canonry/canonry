// URL parsing, one level of percent decoding, case folding and the stable
// Array.sort primitive are runtime boundaries. Treat the decoded and raw names
// as independent strings. Neither comparison can change a surviving pair.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, method, name } from './syntax.mjs'

const file = 'packages/contracts/src/url-normalize.ts'
const clicks = 'fbclid gclid msclkid ttclid li_fat_id igshid yclid dclid gbraid wbraid bingid'
const tracking = (clicks + ' mc_cid mc_eid _ga _gl gtm_latency gtm_debug').split(' ')
const ignored = 'preview preview_id preview_nonce _thumbnail_id v ver version'.split(' ')
const member = (symbol, keys) => '(or ' + keys.map(key => '(= ' + symbol + ' "' + key + '")').join(' ') + ')'

function literals(tree, id) {
  const variable = tree.statements.filter(ts.isVariableStatement).find(s => s.declarationList.declarations[0].name.text === id)
  const [, initializer] = declaration(variable)
  assert.ok(ts.isNewExpression(initializer) && name(initializer.expression) === 'Set' && initializer.arguments.length === 1)
  const [items] = initializer.arguments
  assert.ok(ts.isArrayLiteralExpression(items))
  const keys = items.elements.map(item => {
    assert.ok(ts.isStringLiteral(item) && /^[a-z_]+$/.test(item.text))
    return item.text
  })
  assert.equal(new Set(keys).size, keys.length)
  return keys
}

function result(stmt) {
  assert.ok(ts.isReturnStatement(stmt) && stmt.expression)
  return stmt.expression
}

function branch(stmt) {
  assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement)
  return stmt.expression
}

function decision(expr, terms) {
  const read = node => decision(node, terms)
  const text = expr.getText()
  if (Object.hasOwn(terms, text)) return terms[text]
  if (ts.isParenthesizedExpression(expr)) return read(expr.expression)
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.ExclamationToken) return '(not ' + read(expr.operand) + ')'
  assert.ok(ts.isBinaryExpression(expr), text)
  const op = expr.operatorToken.getText()
  assert.ok(op === '&&' || op === '||')
  return '(' + (op === '&&' ? 'and' : 'or') + ' ' + read(expr.left) + ' ' + read(expr.right) + ')'
}

function policy(tree, body) {
  const tracked = body('isTrackingQueryKey', ['key'], 1)
  const isTracking = decision(result(tracked[0]), {
    'TRACKING_KEYS.has(key)': member('folded', literals(tree, 'TRACKING_KEYS')),
    "key.startsWith('utm_')": '(str.prefixof "utm_" folded)',
  })
  const [empty, skip, keep] = body('keepQueryPair', ['{ key, value }', 'landingPage'], 3)
  const terms = {
    'key': '(distinct raw "")', 'value === null': 'flag', landingPage: 'landing',
    'isTrackingQueryKey(decodePercentEscapes(key).toLowerCase())': isTracking,
    'NON_IDENTITY_KEYS.has(key)': member('raw', literals(tree, 'NON_IDENTITY_KEYS')),
    true: 'true', false: 'false',
  }
  const read = n => decision(n, terms)
  const arm = (stmt, otherwise) => '(ite ' + read(branch(stmt)) + ' ' + read(result(stmt.thenStatement)) + ' ' + otherwise + ')'
  return {
    name: 'URL tracking vs landing page key policy',
    variables: { raw: 'String', folded: 'String', flag: 'Bool', landing: 'Bool' },
    actual: arm(empty, arm(skip, read(result(keep)))),
    expected: '(not (or (and flag (= raw "")) (= (str.substr folded 0 4) "utm_") ' + member('folded', tracking) +
      ' (and landing ' + member('raw', ignored) + ')))',
  }
}

function callback(expr, op, site) {
  assert.ok(ts.isCallExpression(expr) && !expr.questionDotToken && expr.arguments.length === 1)
  assert.ok(ts.isPropertyAccessExpression(expr.expression) && !expr.expression.questionDotToken)
  assert.equal(name(expr.expression.name), op)
  const [fn] = expr.arguments
  assert.ok(ts.isArrowFunction(fn) && !fn.modifiers?.length)
  assert.equal(fn.parameters.length, op === 'sort' ? 2 : 1)
  const args = fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.dotDotDotToken)
    return name(p.name)
  })
  if (op !== 'sort') site(fn) // The lexical-order pass registers the comparator.
  let value = fn.body
  while (ts.isParenthesizedExpression(value)) value = value.expression
  return [expr.expression.expression, value, ...args]
}

// Split on the first literal '=' only. An opaque remainder may itself contain
// '=', percent escapes, '+' or be empty. A valueless flag has a distinct tag.
function roundTrip(body, site) {
  const [empty, parse] = body('parseQuery', ['query'], 2)
  assert.equal(branch(empty).getText(), "query === ''")
  assert.equal(result(empty.thenStatement).getText(), '[]')
  const [split, block, pair] = callback(result(parse), 'map', site)
  assert.equal(method(split, 'query', 'split', 1)[0].text, '&')
  assert.equal(block.statements.length, 3)
  const [eq, index] = declaration(block.statements[0])
  assert.equal(method(index, pair, 'indexOf', 1)[0].text, '=')
  const flag = block.statements[1]
  assert.equal(branch(flag).getText(), eq + ' === -1')
  function parts(expr) {
    assert.ok(ts.isObjectLiteralExpression(expr) && expr.properties.length === 2)
    return Object.fromEntries(expr.properties.map(p => {
      assert.ok(ts.isPropertyAssignment(p))
      return [name(p.name), p.initializer]
    }))
  }
  const absent = parts(result(flag.thenStatement))
  assert.equal(name(absent.key), pair)
  assert.equal(absent.value.kind, ts.SyntaxKind.NullKeyword)
  const present = parts(result(block.statements[2]))
  assert.deepEqual(method(present.key, pair, 'slice', 2).map(arg => arg.getText()), ['0', eq])
  const [start] = method(present.value, pair, 'slice', 1)
  assert.ok(ts.isBinaryExpression(start) && name(start.left) === eq && ts.isNumericLiteral(start.right))
  assert.equal(start.operatorToken.getText(), '+')
  assert.match(start.right.text, /^\d$/)
  const encoded = result(body('encodeQuery', ['pairs'], 1)[0])
  assert.ok(ts.isCallExpression(encoded) && !encoded.questionDotToken && encoded.arguments.length === 1)
  assert.ok(ts.isPropertyAccessExpression(encoded.expression) && !encoded.expression.questionDotToken && name(encoded.expression.name) === 'join')
  assert.equal(encoded.arguments[0].text, '&')
  const [source, choice, p] = callback(encoded.expression.expression, 'map', site)
  assert.equal(name(source), 'pairs')
  assert.ok(ts.isConditionalExpression(choice))
  assert.equal(choice.condition.getText(), p + '.value === null')
  assert.equal(choice.whenTrue.getText(), p + '.key')
  const template = choice.whenFalse
  assert.ok(ts.isTemplateExpression(template))
  assert.deepEqual(template.templateSpans.map(s => s.expression.getText()), [p + '.key', p + '.value'])
  const [head, join, tail] = [template.head.text, ...template.templateSpans.map(s => s.literal.text)]
  assert.ok([head, join, tail].every(s => /^=*$/.test(s)))
  // At any separator (even a later '=') the two slices and separator
  // must reconstruct the original UTF-16 sequence. Flags bypass slicing.
  return `
lemma QueryRawPair(raw: seq<char>, i: int)
  ensures 0 <= i < |raw| && raw[i] == '=' ==>
    "${head}" + raw[..i] + "${join}" + raw[i + ${start.right.text}..] + "${tail}" == raw
{
  if 0 <= i < |raw| && raw[i] == '=' {
    assert raw[i..i+1] == ['='];
    assert raw[..i] + raw[i..i+1] + raw[i+1..] == raw;
  }
}
`
}

function projection(steps, ordered, site) {
  const [pairs, filter] = declaration(steps[0])
  const [input, guard, row] = callback(filter, 'filter', site)
  const [query] = call(input, 'parseQuery', 1)
  assert.equal(query.getText(), ordered ? 'queryPart' : 'url.search.slice(1)')
  const [pair, landing] = call(guard, 'keepQueryPair', 2)
  assert.equal(name(pair), row)
  assert.equal(landing.kind, ordered ? ts.SyntaxKind.TrueKeyword : ts.SyntaxKind.FalseKeyword)
  if (ordered) {
    const [array, compare, a, b] = callback(steps[1].expression, 'sort', site)
    assert.equal(name(array), pairs)
    assert.deepEqual(call(compare, 'compareText', 2).map(arg => arg.getText()), [a + '.key', b + '.key'])
    assert.equal(branch(steps[2]).getText(), pairs + '.length === 0')
    assert.equal(name(result(steps[2].thenStatement)), 'pathPart')
    const output = result(steps[3])
    assert.ok(ts.isTemplateExpression(output) && !output.head.text)
    assert.deepEqual(output.templateSpans.map(s => s.literal.text), ['?', ''])
    assert.equal(name(output.templateSpans[0].expression), 'pathPart')
    assert.equal(name(call(output.templateSpans[1].expression, 'encodeQuery', 1)[0]), pairs)
  } else {
    const output = result(steps[1])
    assert.ok(ts.isConditionalExpression(output) && output.condition.getText() === pairs + '.length')
    assert.equal(output.whenFalse.text, '')
    assert.ok(ts.isBinaryExpression(output.whenTrue) && output.whenTrue.operatorToken.getText() === '+')
    assert.equal(output.whenTrue.left.text, '?')
    assert.equal(name(call(output.whenTrue.right, 'encodeQuery', 1)[0]), pairs)
  }
}

export function queryModel() {
  const sites = []
  const site = fn => sites.push({ file, start: fn.getStart() })
  for (const { tree } of proofSources([{ file }])) {
    const ids = declarations(tree)
    assert.ok(!ids.has('Set'))
    imported(tree, './text-order.js', 'compareText')
    for (const id of ['TRACKING_KEYS', 'NON_IDENTITY_KEYS', 'decodePercentEscapes']) assert.equal(ids.get(id), 1)
    function body(id, args, size) {
      assert.equal(ids.get(id), 1, id)
      const fn = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === id)
      assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
      assert.deepEqual(fn.parameters.map(p => {
        assert.ok(!p.initializer && !p.dotDotDotToken)
        return p.name.getText()
      }), args)
      if (size) assert.equal(fn.body.statements.length, size)
      site(fn)
      return fn.body.statements
    }
    const claims = [policy(tree, body)]
    const proof = roundTrip(body, site)
    projection(body('stripTrackingUrlQuery', ['url'], 2), false, site)
    projection(body('normalizeUrlPath', ['input']).slice(-4), true, site)
    return { claims, sites, proof }
  }
}
