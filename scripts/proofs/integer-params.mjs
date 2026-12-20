// The same integer flag can arrive as text or through a typed caller. Check
// its actual preprocess function, optionality, default and allowed interval.
// The decimal grammar has its own automaton in cli-numbers.mjs.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import * as contracts from '../../packages/contracts/src/index.ts'
import { integerParameter } from '../../packages/contracts/src/decimal-integer.ts'
import { proofSources } from './sources.mjs'
import { call, declarations, imported, method, name } from './syntax.mjs'

const file = 'packages/contracts/src/decimal-integer.ts'
export const integerParamRules = ['integerInput', 'integerParameter'].map(name => ({ file, name }))
const max = Number.MAX_SAFE_INTEGER
const params = [
  ['adsLiveDeliveryQuery', 'lookbackDays', 1, 30, 7],
  ['adsUnresolvedOperationListQuery', 'limit', 1, 200, 100],
  ['agentConversationListQuery', 'offset', 0, max, 0],
  ['agentConversationListQuery', 'limit', 1, 100, 50],
  ['agentMemoryListQuery', 'limit', 1, 100],
  ['competitorSuggestionsQuery', 'minAnswers', 1, 1000],
  ['competitorSuggestionsQuery', 'limit', 1, 100],
  ['googleMarketingSnapshotPageQuery', 'limit', 1, 100],
  ['logQuery', 'limit', 1, 200, 100],
  ['sentimentEvidenceRequest', 'limit', 1, 100, 50],
  ['sentimentJobRequest', 'attemptLimit', 1, 200, 50],
  ['sentimentSummaryRequest', 'queryLimit', 1, 500, 25],
  ['sourceBreakdownQuery', 'lastSweeps', 1, 100],
  ...['BackfillSelection', 'CompareRequest', 'EvidenceRequest', 'Selection', 'SummaryRequest']
    .map(type => ['sentiment' + type, 'revision', 1, max]),
]

function returned(tree, id, arg) {
  assert.equal(declarations(tree).get(id), 1, id)
  const fn = tree.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name.text === id)
  assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
  assert.equal(fn.parameters.length, 1)
  const [parameter] = fn.parameters
  assert.ok(!parameter.initializer && !parameter.dotDotDotToken && name(parameter.name) === arg)
  assert.equal(fn.body.statements.length, 1)
  const [stmt] = fn.body.statements
  assert.ok(ts.isReturnStatement(stmt))
  return stmt.expression
}

function inputPath(tree) {
  imported(tree, 'zod', 'z')
  const [normalizer, target] = method(returned(tree, 'integerParameter', 'bounds'), 'z', 'preprocess', 2)
  assert.equal(name(normalizer), 'integerInput')
  assert.equal(name(target), 'bounds')
  const test = returned(tree, 'integerInput', 'value')
  assert.ok(ts.isConditionalExpression(test))
  const { condition, whenTrue, whenFalse } = test
  assert.ok(ts.isBinaryExpression(condition) && condition.operatorToken.getText() === '===')
  assert.ok(ts.isTypeOfExpression(condition.left) && name(condition.left.expression) === 'value')
  assert.ok(ts.isStringLiteral(condition.right) && condition.right.text === 'string')
  assert.equal(name(call(whenTrue, 'parseDecimalInteger', 1)[0]), 'value')
  assert.equal(name(whenFalse), 'value')
}

function constraint(def) {
  assert.ok(!def.when, 'Unexpected conditional bound')
  if (def.check === 'number_format') {
    assert.equal(def.format, 'safeint')
    return `(and (<= (- ${max}) n) (<= n ${max}))`
  }
  assert.ok(Number.isSafeInteger(def.value) && def.value >= 0)
  assert.ok(def.check === 'greater_than' || def.check === 'less_than')
  const op = (def.check === 'greater_than' ? '>' : '<') + (def.inclusive ? '=' : '')
  return `(${op} n ${def.value})`
}

export function integerParamClaims() {
  for (const { tree } of proofSources([{ file }])) inputPath(tree)
  return params.map(([owner, key, min, upper, fallback]) => {
    const label = owner + '.' + key
    const schema = contracts[owner + 'Schema'].shape[key]
    assert.equal(schema.type, fallback === undefined ? 'optional' : 'pipe', label)
    const pipe = fallback === undefined ? schema.unwrap() : schema
    assert.equal(pipe.type, 'pipe', label)
    const { in: input, out } = pipe.def
    for (const wrapper of [schema, pipe, input, out]) {
      if (wrapper.type !== 'number') assert.ok(!wrapper.def.checks?.length, label)
    }
    assert.equal(input.def.transform, contracts.integerInput, label)
    assert.equal(input.type, 'transform', label)
    assert.equal(input.def.transform, integerParameter(out).def.in.def.transform, label)
    assert.equal(out.type, fallback === undefined ? 'number' : 'default', label)
    if (fallback !== undefined) {
      assert.equal(out.def.defaultValue, fallback, label)
      assert.ok(fallback >= min && fallback <= upper, label)
    }
    const bounds = fallback === undefined ? out : out.unwrap()
    assert.ok(bounds.type === 'number' && !bounds.def.coerce, label)
    const checks = bounds.def.checks.map(c => c._zod.def)
    assert.ok(checks.some(c => c.check === 'number_format' && c.format === 'safeint'), label)
    return {
      name: label, variables: { n: 'Int' },
      actual: '(and ' + checks.map(constraint).join(' ') + ')',
      expected: `(and (<= ${min} n) (<= n ${upper}))`,
    }
  })
}
