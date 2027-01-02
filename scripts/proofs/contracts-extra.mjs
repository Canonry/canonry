// Coverage is computed from array populations in measurement-report.ts and
// visibility-report-reader.ts. Each count is at most 2^32 - 1. Three excluded
// fields, one sum and one subtraction fit exactly in binary64 (see exact-sums).
// The count guard itself is checked over *all* JS numbers. Native entries,
// filtering and object spread on ordinary data records preserve key identity.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { fp } from './float.mjs'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, method, name } from './syntax.mjs'

const file = 'packages/contracts/src/coverage-rate.ts'
export const extraContractRules = ['assertCount', 'rateOverChecked', 'rateOverCheckedAnswers'].map(name => ({ file, name }))

function body(tree, id, args, length) {
  const fn = tree.statements.find(s => ts.isFunctionDeclaration(s) && name(s.name) === id)
  assert.ok(fn.body && !fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
  assert.deepEqual(fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.questionToken && !p.dotDotDotToken)
    return name(p.name)
  }), args)
  assert.equal(fn.body.statements.length, length)
  return fn.body.statements
}

function uncast(node) {
  return ts.isAsExpression(node) ? node.expression : node
}

function guard(stmt, messageInputs) {
  assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement)
  const arm = stmt.thenStatement
  const statements = ts.isBlock(arm) ? arm.statements : [arm]
  assert.equal(statements.length, 1)
  const [exit] = statements
  if (!messageInputs) {
    assert.ok(ts.isReturnStatement(exit) && exit.expression.kind === ts.SyntaxKind.NullKeyword)
  } else {
    assert.ok(ts.isThrowStatement(exit) && ts.isNewExpression(exit.expression))
    const error = exit.expression
    assert.equal(name(error.expression), 'RangeError')
    assert.equal(error.arguments.length, 1)
    const [message] = error.arguments
    assert.ok(ts.isStringLiteral(message) || ts.isTemplateExpression(message)
      && message.templateSpans.every(span => messageInputs.includes(name(span.expression))))
  }
  return stmt.expression
}

const comparisons = new Map([['<', 'lt'], ['>', 'gt'], ['<=', 'leq'], ['>=', 'geq'], ['===', 'eq']])
function countGuard(node) {
  if (ts.isParenthesizedExpression(node)) return countGuard(node.expression)
  if (ts.isIdentifier(node) && node.text === 'value') return 'x'
  if (ts.isNumericLiteral(node)) return fp(Number(node.text))
  if (ts.isCallExpression(node)) {
    const [arg] = method(node, 'Number', 'isInteger', 1)
    const x = countGuard(arg)
    return `(and (not (fp.isInfinite ${x})) (fp.eq ${x} (fp.roundToIntegral RTZ ${x})))`
  }
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
    return '(not ' + countGuard(node.operand) + ')'
  assert.ok(ts.isBinaryExpression(node))
  const token = node.operatorToken.getText()
  const op = comparisons.has(token) ? 'fp.' + comparisons.get(token) : { '&&': 'and', '||': 'or' }[token]
  assert.ok(op)
  return '(' + op + ' ' + countGuard(node.left) + ' ' + countGuard(node.right) + ')'
}

// Integer expressions stay within a single additive step. A missing value
// inside an entry is distinct from an absent entry, which gets no iteration.
function operand(node, scope) {
  if (ts.isParenthesizedExpression(node)) return operand(node.expression, scope)
  if (ts.isNumericLiteral(node) && /^\d{1,9}$/.test(node.text)) return node.text
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
    assert.equal(name(node.left), 'count')
    assert.ok(scope.bucket)
    return '(ite defined amount ' + operand(node.right, scope) + ')'
  }
  const key = name(node)
  assert.ok(Object.hasOwn(scope, key) && typeof scope[key] === 'string', key)
  return scope[key]
}

function compare(node, scope) {
  assert.ok(ts.isBinaryExpression(node))
  const token = node.operatorToken.getText()
  assert.ok(comparisons.has(token))
  return '(' + (token === '===' ? '=' : token) + ' ' + operand(node.left, scope) + ' ' + operand(node.right, scope) + ')'
}

function checked(stmt, field) {
  assert.ok(ts.isExpressionStatement(stmt))
  const [label, value] = call(stmt.expression, 'assertCount', 2)
  assert.ok(field ? ts.isStringLiteral(label) && label.text === field : name(label) === 'field')
  return value
}

function pair(pattern, field) {
  assert.ok(ts.isArrayBindingPattern(pattern) && pattern.elements.length === 2)
  for (const [index, item] of pattern.elements.entries()) {
    assert.ok(ts.isBindingElement(item) && !item.propertyName && !item.initializer && !item.dotDotDotToken)
    if (!index && !field) assert.ok(!item.name)
    else assert.equal(name(item.name), index ? 'count' : 'field')
  }
}

function exclusionStep(initial, loop, entries, attached) {
  assert.ok(ts.isVariableStatement(initial) && initial.declarationList.flags & ts.NodeFlags.Let)
  assert.equal(initial.declarationList.declarations.length, 1)
  const [accumulator] = initial.declarationList.declarations
  const key = name(accumulator.name)
  assert.ok(!['field', 'count', 'bucket'].includes(key))
  const start = operand(accumulator.initializer, {})
  assert.ok(ts.isForOfStatement(loop) && !loop.awaitModifier && ts.isBlock(loop.statement))
  assert.equal(name(loop.expression), entries)
  assert.ok(ts.isVariableDeclarationList(loop.initializer) && loop.initializer.flags & ts.NodeFlags.Const)
  assert.equal(loop.initializer.declarations.length, 1)
  const [entry] = loop.initializer.declarations
  assert.ok(!entry.initializer)
  pair(entry.name, true)
  assert.equal(loop.statement.statements.length, 2)
  const [check, update] = loop.statement.statements
  const scope = { [key]: 'prior', bucket: true }
  const validated = operand(checked(check), scope)
  assert.ok(ts.isExpressionStatement(update) && ts.isBinaryExpression(update.expression))
  const operation = update.expression
  assert.equal(name(operation.left), key)
  const op = { '+=': '+', '-=': '-' }[operation.operatorToken.getText()]
  assert.ok(op)
  const next = '(' + op + ' prior ' + operand(operation.right, scope) + ')'

  const [filter] = method(attached, 'Object', 'fromEntries', 1)
  const [predicate] = method(filter, entries, 'filter', 1)
  assert.ok(ts.isArrowFunction(predicate) && !predicate.modifiers?.length)
  assert.equal(predicate.parameters.length, 1)
  const [arg] = predicate.parameters
  assert.ok(!arg.initializer && !arg.dotDotDotToken)
  pair(arg.name, false)
  const shown = compare(predicate.body, { bucket: true })
  // Base and arbitrary prefix extension. The only admitted update touches
  // the accumulator; filter keeps the entire original key/value pair.
  return {
    name: 'coverage.excludeEachAnswerOnce',
    variables: { defined: 'Bool', prior: 'Int', amount: 'Int' },
    actual: `(and (= ${start} 0)
      (= ${validated} (ite defined amount 0))
      (= (- ${next} prior) (ite defined amount 0))
      (= ${shown} (and defined (> amount 0))))`,
    expected: 'true',
  }
}

function coverage(tree) {
  const statements = body(tree, 'rateOverCheckedAnswers', ['numerator', 'answers', 'excluded'], 12)
  const [hits, total, items, start, loop, excess, remaining, overflow, empty, record, counts, result] = statements
  const [entries, source] = declaration(items)
  assert.equal(name(method(uncast(source), 'Object', 'entries', 1)[0]), 'excluded')
  const [attached, selection] = declaration(counts)
  const step = exclusionStep(start, loop, entries, selection)
  // Each input must pass the binary64 guard before entering the integer
  // model. Rejecting a negative total later would still admit a fraction.
  assert.equal(name(checked(hits, 'numerator')), 'numerator')
  assert.equal(name(checked(total, 'answers')), 'answers')
  const accumulator = name(start.declarationList.declarations[0].name)
  const scope = { numerator: 'n', answers: 'a', [accumulator]: 'e' }
  const overExcluded = compare(guard(excess, Object.keys(scope)), scope)
  const [denominator, difference] = declaration(remaining)
  assert.ok(ts.isBinaryExpression(difference))
  const op = difference.operatorToken.getText()
  assert.ok(op === '-' || op === '+')
  const basis = '(' + op + ' ' + operand(difference.left, scope) + ' ' + operand(difference.right, scope) + ')'
  scope[denominator] = basis
  const overCounted = compare(guard(overflow, Object.keys(scope)), scope)
  const unavailable = compare(guard(empty), scope)

  const [rate, object] = declaration(record)
  assert.ok(ts.isObjectLiteralExpression(object))
  const fields = new Map()
  for (const prop of object.properties) {
    assert.ok(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop) && !prop.objectAssignmentInitializer)
    fields.set(name(prop.name), prop.initializer ?? prop.name)
  }
  assert.equal(object.properties.length, 3)
  assert.deepEqual([...fields.keys()].sort(), ['denominator', 'numerator', 'rate'])
  const division = fields.get('rate')
  assert.ok(ts.isBinaryExpression(division) && division.operatorToken.kind === ts.SyntaxKind.SlashToken)
  assert.ok(ts.isReturnStatement(result))
  const output = uncast(result.expression)
  assert.ok(ts.isObjectLiteralExpression(output))
  assert.deepEqual(output.properties.map(p => {
    assert.ok(ts.isSpreadAssignment(p))
    return name(p.expression)
  }), [rate, attached])

  // On success the population partitions into hits, misses and exclusions.
  // Equal integer operands imply equal native division, even for a rare hit.
  const valid = '(and (>= skipped 0) (>= hits 0) (>= total (+ hits skipped)))'
  const rejected = `(or (< n 0) (< a 0) (< e 0) ${overExcluded} ${overCounted})`
  const resultContract = `(and
      (= (not ${rejected}) ${valid})
      (=> ${valid} (= ${unavailable} (= total skipped)))
      (=> (and ${valid} (> total skipped)) (and
        (= ${operand(fields.get('numerator'), scope)} hits)
        (= (+ ${operand(fields.get('denominator'), scope)} skipped) total)
        (= ${operand(division.left, scope)} hits)
        (= (+ ${operand(division.right, scope)} skipped) total))))`
  const [n, a, e] = wrapper(tree)
  return [step, {
    name: 'coverage.checkedPopulation',
    variables: { hits: 'Int', total: 'Int', skipped: 'Int' },
    actual: `(let ((n hits) (a total) (e skipped)) (=> (>= skipped 0) ${resultContract}))`,
    expected: 'true',
  }, {
    name: 'coverage.singleBucket',
    variables: { hits: 'Int', misses: 'Int', skipped: 'Int' },
    actual: `(let ((total (+ hits misses skipped))) (let ((n ${n}) (a ${a}) (e ${e})) ${resultContract}))`,
    expected: 'true',
  }]
}

function wrapper(tree) {
  const [out] = body(tree, 'rateOverChecked', ['numerator', 'answers', 'excluded', 'field'], 1)
  assert.ok(ts.isReturnStatement(out))
  const [hits, total, record] = call(out.expression, 'rateOverCheckedAnswers', 3)
  const object = uncast(record)
  assert.ok(ts.isObjectLiteralExpression(object) && object.properties.length === 1)
  const [entry] = object.properties
  assert.ok(ts.isPropertyAssignment(entry) && ts.isComputedPropertyName(entry.name))
  assert.equal(name(entry.name.expression), 'field')
  const inputs = { numerator: 'hits', answers: 'total', excluded: 'skipped' }
  return [hits, total, entry.initializer].map(node => operand(node, inputs))
}

export function extraContractClaims() {
  const claims = []
  for (const { tree } of proofSources([{ file }])) {
    const symbols = declarations(tree)
    for (const { name } of extraContractRules) assert.equal(symbols.get(name), 1)
    for (const global of ['Object', 'Number', 'RangeError']) assert.ok(!symbols.has(global))
    assert.ok(tree.statements.every(s => ts.isFunctionDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)))
    const fields = tree.statements.find(s => ts.isTypeAliasDeclaration(s) && s.name.text === 'ExcludedAnswerField')
    assert.deepEqual(fields.type.types.map(t => t.literal.text).sort(), ['citationNotMeasured', 'unattributed', 'unchecked'])
    const [check] = body(tree, 'assertCount', ['name', 'value'], 1)
    claims.push({
      name: 'coverage.acceptExactlyNonnegativeIntegers',
      variables: { x: 'Float64' },
      actual: '(not ' + countGuard(guard(check, ['name', 'value'])) + ')',
      expected: `(and (fp.geq x ${fp(0)}) (not (fp.isInfinite x)) (fp.eq x (fp.roundToIntegral RNE x)))`,
    }, ...coverage(tree))
  }
  return claims
}
