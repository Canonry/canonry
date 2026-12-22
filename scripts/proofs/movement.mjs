// A sweep is observable here only through emptiness and unions of Set.add
// writes. Lower each checked loop to its image, preserving the actual guards,
// callbacks, defaults, set operands and returned DTO fields.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { CitationStates, isCitationStateMeasured } from '../../packages/contracts/src/index.ts'
import { isCitationStateMeasured as measured } from '../../packages/contracts/src/citation-measurement.ts'
import { proofSources } from './sources.mjs'

const file = 'packages/intelligence/src/movement-summary.ts'
const rows = 'set<GaugeRow>'
const ids = 'set<string>'
const signal = 'GaugeRow -> bool'
const options = 'MovementOptions'
const summary = ['Movement', rows, rows, options]
const signatures = {
  buildMovementSummary: summary,
  buildCitationMovementSummary: summary,
  buildMentionMovementSummary: summary,
  buildMovementComparison: ['SweepComparison', rows, rows, options],
  buildSignalMovementSummary: ['Movement', rows, rows, signal, options, signal],
  withQueryLists: ['Movement', 'MovementStats', ids, ids, 'MovementLookup'],
  resolveQueryTexts: ['MovementLabels', ids, 'MovementLookup'],
  collectQueryIds: [ids, rows],
  collectActiveQueryIds: [ids, rows, signal],
  intersection: [ids, ids, ids],
  difference: [ids, ids, ids],
}
export const movementRules = Object.keys(signatures).map(name => ({ file, name }))
export const movementLemmas = [
  'MovementSets', 'MovementLabelsResolved', 'MovementBaskets', 'MovementChanges', 'MovementSelection',
  'MovementSignals', 'MovementReversal', 'MovementIndependence', 'MovementBalance',
]
const imports = ['CitationStates', 'isCitationStateMeasured']
const arity = new Map(Object.entries(signatures).map(([name, types]) => [name, types.length - 1]))
arity.set('compareBaskets', 3)
arity.set('movementTone', 2)
arity.set('isCitationStateMeasured', 1)

function id(node) {
  assert.ok(ts.isIdentifier(node))
  return node.text
}

function bind(scope, node, value) {
  const key = id(node)
  assert.ok(!scope.has(key) && !arity.has(key) && key !== 'CitationStates' && key !== 'Set', key)
  scope.set(key, value)
}

function member(node) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  return [id(node.expression), id(node.name)]
}

function method(node, key, count) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === count)
  const [owner, property] = member(node.expression)
  assert.equal(property, key)
  return [owner, ...node.arguments]
}

function binding(list) {
  assert.ok(ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const))
  assert.equal(list.declarations.length, 1)
  return list.declarations[0]
}

function emptySet(node) {
  assert.ok(ts.isNewExpression(node) && id(node.expression) === 'Set' && node.arguments?.length === 0)
  return '{}'
}

function emptyArray(node) {
  assert.ok(ts.isArrayLiteralExpression(node) && node.elements.length === 0)
  return 'MovementLabels({}, map[])'
}

// Object spreads may only supply the base statistics or the two basket
// flags. Reject overrides, extra keys or a changed callee.
function record(node, expr) {
  const fields = new Map()
  const spread = Symbol('spread')
  for (const p of node.properties) {
    if (ts.isSpreadAssignment(p)) {
      fields.set(spread, expr(p.expression))
    } else {
      assert.ok(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer))
      fields.set(id(p.name), expr(p.initializer ?? p.name))
    }
  }
  assert.equal(fields.size, node.properties.length)
  const take = key => {
    const value = fields.get(key)
    assert.ok(fields.delete(key), key)
    return value
  }
  let result
  if (fields.has('gained')) {
    result = 'MovementStats(' + ['gained', 'lost', 'tone', 'hasPreviousRun'].map(take).join(', ') + ')'
  } else if (fields.has('gainedQueries')) {
    result = `Movement(${take(spread)}, Some(${take('gainedQueries')}), Some(${take('lostQueries')}))`
  } else {
    const flags = fields.has(spread) ? take(spread) : `BasketComparison(${take('comparable')}, ${take('querySetChanged')})`
    const rest = ['previousRunAt', 'currentQueryCount', 'previousQueryCount', 'comparableQueryCount',
      'addedQueryCount', 'removedQueryCount', 'addedQueries', 'removedQueries']
    result = `SweepComparison(${take('hasPreviousRun')}, ${flags}, ${rest.map(take).join(', ')})`
  }
  assert.equal(fields.size, 0)
  return result
}

function expression(node, scope, predicates) {
  const expr = n => expression(n, scope, predicates)
  const read = key => {
    assert.ok(scope.has(key), key)
    return scope.get(key)
  }
  if (ts.isIdentifier(node)) return read(id(node))
  if (node.kind === ts.SyntaxKind.TrueKeyword) return 'true'
  if (node.kind === ts.SyntaxKind.FalseKeyword) return 'false'
  if (node.kind === ts.SyntaxKind.NullKeyword) return 'None'
  if (ts.isNumericLiteral(node)) {
    assert.equal(node.text, '0')
    return '0'
  }
  if (ts.isStringLiteral(node)) {
    assert.match(node.text, /^[a-z]+$/)
    return JSON.stringify(node.text)
  }
  if (ts.isNewExpression(node)) return emptySet(node)
  if (ts.isArrayLiteralExpression(node)) return emptyArray(node)
  if (ts.isObjectLiteralExpression(node)) return record(node, expr)
  if (ts.isArrowFunction(node)) {
    assert.ok(!node.modifiers?.length && node.parameters.length <= 1)
    const local = new Map()
    for (const p of node.parameters) {
      assert.ok(!p.dotDotDotToken && !p.initializer && !p.questionToken)
      bind(local, p.name, 'answer')
    }
    // Name the predicates by their argument positions in the public builders.
    const name = ts.isParameterDeclaration(node.parent) ? 'MovementDefault' :
      predicates.builder + (node.parent.arguments.indexOf(node) === 2 ? 'Active' : 'Observed')
    predicates.functions.push(`ghost function ${name}(answer: GaugeRow): bool { ${expression(node.body, local)} }\n`)
    return name
  }
  if (ts.isPropertyAccessExpression(node)) {
    const [owner, key] = member(node)
    if (owner === 'CitationStates') {
      assert.ok(Object.hasOwn(CitationStates, key))
      return JSON.stringify(CitationStates[key])
    }
    if (key === 'size') return '|' + read(owner) + '|'
    assert.ok(['citationState', 'answerMentioned', 'queryId', 'queryLookup'].includes(key))
    return read(owner) + '.' + key
  }
  if (ts.isCallExpression(node)) {
    assert.ok(!node.questionDotToken)
    if (ts.isPropertyAccessExpression(node.expression)) {
      if (id(node.expression.name) === 'filter') {
        const [owner, predicate] = method(node, 'filter', 1)
        return `(set r | r in ${read(owner)} && ${expr(predicate)}(r))`
      }
      const [owner, key] = method(node, 'has', 1)
      return `(${expr(key)} in ${read(owner)})`
    }
    const target = id(node.expression)
    const args = node.arguments.map(expr)
    if (scope.has(target)) {
      assert.equal(args.length, 1)
      return read(target) + '(' + args[0] + ')'
    }
    if (target === 'buildSignalMovementSummary' && args.length === 4) args.push('MovementDefault')
    assert.equal(args.length, arity.get(target), target)
    return target + '(' + args.join(', ') + ')'
  }
  if (ts.isConditionalExpression(node)) return `(if ${expr(node.condition)} then ${expr(node.whenTrue)} else ${expr(node.whenFalse)})`
  if (ts.isPrefixUnaryExpression(node)) {
    assert.equal(node.operator, ts.SyntaxKind.ExclamationToken)
    return '!' + expr(node.operand)
  }
  assert.ok(ts.isBinaryExpression(node))
  const op = node.operatorToken.getText()
  if (op === '??') {
    const [owner, key] = member(node.left)
    assert.ok(key === 'previousRunAt' && node.right.kind === ts.SyntaxKind.NullKeyword)
    return read(owner) + '.previousRunAt'
  }
  const operator = { '===': '==', '!==': '!=', '>': '>', '&&': '&&', '||': '||' }[op]
  assert.ok(operator)
  if (ts.isPropertyAccessExpression(node.left)) {
    const [owner, key] = member(node.left)
    if (key === 'length') {
      assert.ok(['===', '!==', '>'].includes(op) && expr(node.right) === '0')
      return `(|${read(owner)}| ${operator} 0)`
    }
    if (key === 'answerMentioned') {
      assert.ok(['===', '!=='].includes(op))
      return `(${expr(node.left)} ${operator} Value(${expr(node.right)}))`
    }
    if (key === 'queryId' && op === '&&') return `(${expr(node.left)} != "" && ${expr(node.right)})`
  }
  return `(${expr(node.left)} ${operator} ${expr(node.right)})`
}

function loop(statements, scope) {
  assert.equal(statements.length, 3)
  const [init, each, result] = statements
  assert.ok(ts.isVariableStatement(init) && ts.isReturnStatement(result))
  const out = binding(init.declarationList)
  assert.ok(ts.isForOfStatement(each) && !each.awaitModifier && ts.isBlock(each.statement))
  const key = binding(each.initializer)
  assert.ok(!key.initializer)
  const from = expression(each.expression, scope)
  bind(scope, out.name, 'out')
  bind(scope, key.name, 'item')
  const body = each.statement.statements
  const branch = body.at(-1)
  assert.ok(ts.isIfStatement(branch) && !branch.elseStatement && ts.isExpressionStatement(branch.thenStatement))
  if (ts.isArrayLiteralExpression(out.initializer)) {
    emptyArray(out.initializer)
    assert.ok(body.length === 2 && ts.isVariableStatement(body[0]))
    const text = binding(body[0].declarationList)
    const [lookup, arg] = method(text.initializer, 'get', 1)
    assert.equal(id(arg), id(key.name))
    bind(scope, text.name, 'text')
    assert.equal(id(branch.expression), id(text.name))
    const [target, value] = method(branch.thenStatement.expression, 'push', 1)
    assert.equal(target, id(out.name))
    assert.equal(id(value), id(text.name))
    assert.equal(method(result.expression, 'sort', 0)[0], target)
    assert.ok(scope.has(lookup))
    const labels = scope.get(lookup) + '.value'
    return `MovementLabels(${from}, map item | item in ${from} && item in ${labels} && ${labels}[item] != "" :: ${labels}[item])`
  }
  emptySet(out.initializer)
  assert.equal(body.length, 1)
  const [target, value] = method(branch.thenStatement.expression, 'add', 1)
  assert.equal(target, id(out.name))
  assert.equal(id(result.expression), target)
  scope.delete(target)
  let condition = expression(branch.expression, scope)
  if (ts.isPropertyAccessExpression(branch.expression) && id(branch.expression.name) === 'queryId') condition += ' != ""'
  return `set item | item in ${from} && ${condition} :: ${expression(value, scope)}`
}

function block(statements, scope, predicates) {
  if (statements.some(ts.isForOfStatement)) {
    if (ts.isIfStatement(statements[0])) {
      const [guard, ...rest] = statements
      assert.ok(!guard.elseStatement && ts.isReturnStatement(guard.thenStatement))
      emptyArray(guard.thenStatement.expression)
      const test = guard.expression
      assert.ok(ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken)
      const lookup = expression(test.operand, scope)
      return `if ${lookup}.None? then MovementLabels(p0, map[]) else ${loop(rest, scope)}`
    }
    return loop(statements, scope)
  }
  const expr = n => expression(n, scope, predicates)
  const [first, ...rest] = statements
  if (ts.isVariableStatement(first)) {
    const d = binding(first.declarationList)
    const value = expr(d.initializer)
    const key = 'v' + scope.size
    bind(scope, d.name, key)
    return `var ${key} := ${value};\n  ${block(rest, scope, predicates)}`
  }
  if (ts.isIfStatement(first)) {
    assert.ok(!first.elseStatement)
    const yes = first.thenStatement
    if (ts.isReturnStatement(yes)) {
      assert.ok(ts.isPrefixUnaryExpression(first.expression) && first.expression.operator === ts.SyntaxKind.ExclamationToken)
      return `if ${expr(first.expression.operand)}.None? then Movement(${expr(yes.expression)}, None, None) else ${block(rest, scope, predicates)}`
    }
    assert.ok(ts.isBlock(yes))
    return `if ${expr(first.expression)} then (\n  ${block(yes.statements, new Map(scope), predicates)}) else\n  ${block(rest, scope, predicates)}`
  }
  assert.ok(ts.isReturnStatement(first) && !rest.length)
  return expr(first.expression)
}

function translate(tree) {
  const functions = new Map()
  const seen = new Set()
  for (const node of tree.statements) {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) continue
    if (ts.isImportDeclaration(node)) {
      assert.equal(node.moduleSpecifier.text, '@canonry/canonry-contracts')
      assert.ok(!node.importClause.name && !node.importClause.isTypeOnly)
      for (const item of node.importClause.namedBindings.elements) {
        if (item.isTypeOnly) continue
        assert.ok(!item.propertyName)
        seen.add(id(item.name))
      }
      continue
    }
    assert.ok(ts.isFunctionDeclaration(node) && node.body && !node.asteriskToken)
    const name = id(node.name)
    assert.ok(arity.has(name) && !imports.includes(name) && !functions.has(name), name)
    assert.equal(node.parameters.length, arity.get(name))
    const exported = signatures[name]?.at(-1) === options
    assert.deepEqual((node.modifiers ?? []).map(m => m.kind), exported ? [ts.SyntaxKind.ExportKeyword] : [])
    functions.set(name, node)
  }
  assert.deepEqual(seen, new Set(imports))
  const def = functions.get('buildSignalMovementSummary').parameters[4].initializer
  assert.ok(ts.isArrowFunction(def) && !def.parameters.length)
  const predicates = { functions: [] }
  expression(def, new Map(), predicates)
  const bodies = movementRules.map(({ name }) => {
    const fn = functions.get(name)
    const [result, ...types] = signatures[name]
    const scope = new Map()
    const parameters = fn.parameters.map((p, i) => {
      assert.ok(!p.dotDotDotToken && !p.questionToken)
      if (types[i] === options && i === types.length - 1) {
        assert.ok(ts.isObjectLiteralExpression(p.initializer) && !p.initializer.properties.length)
      } else {
        assert.ok(!p.initializer || p.initializer === def)
      }
      bind(scope, p.name, 'p' + i)
      return 'p' + i + ': ' + types[i]
    })
    predicates.builder = name
    return `\nghost function ${name}(${parameters.join(', ')}): ${result} {\n  ${block(fn.body.statements, scope, predicates)}\n}\n`
  }).join('')
  return '\n' + predicates.functions.join('') + bodies
}

export function movementProof() {
  assert.equal(isCitationStateMeasured, measured)
  assert.deepEqual(Object.values(CitationStates).sort(), ['cited', 'not-cited', 'not-measured'])
  for (const { tree } of proofSources([{ file }])) {
    return translate(tree) + readFileSync(new URL('./movement.dfy', import.meta.url), 'utf8')
  }
  throw new Error('Missing movement builders')
}
