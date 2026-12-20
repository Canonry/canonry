// Work on the ordered values after callers have selected the history.
// Each row projects either its citation state or the independently checked
// mentionDisplayStatus. Array lengths, indices and counts fit exactly in JS.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'

const status = 'mentionDisplayStatus'

function id(node) {
  assert.ok(ts.isIdentifier(node))
  return node.text
}

function digit(node) {
  assert.ok(ts.isNumericLiteral(node) && /^\d$/.test(node.text))
  return node.text
}

function binding(list, flag) {
  assert.ok(ts.isVariableDeclarationList(list) && (list.flags & flag) && list.declarations.length === 1)
  const [d] = list.declarations
  return [id(d.name), d.initializer]
}

function operation(node, options) {
  assert.ok(ts.isBinaryExpression(node))
  const token = node.operatorToken.getText()
  assert.ok(options.includes(token))
  return token === '===' ? '==' : token === '!==' ? '!=' : token
}

function projection(node, rows, mention) {
  let access
  if (mention) {
    assert.ok(ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === 1)
    assert.equal(id(node.expression), status)
    access = node.arguments[0]
  } else {
    assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
    assert.equal(id(node.name), 'citationState')
    access = node.expression
  }
  assert.ok(ts.isNonNullExpression(access))
  const item = access.expression
  assert.ok(ts.isElementAccessExpression(item) && !item.questionDotToken && id(item.expression) === rows)
  return item.argumentExpression
}

function scan(tree, mention) {
  const source = mention ? 'computeVisibilityStreak' : 'computeStreak'
  const name = mention ? 'Mention' : 'Citation'
  const matches = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === source)
  assert.equal(matches.length, 1)
  const [fn] = matches
  assert.ok(!fn.asteriskToken && !fn.modifiers?.length && ts.isBlock(fn.body))
  assert.equal(fn.parameters.length, mention ? 2 : 1)
  const params = fn.parameters.map(p => {
    assert.ok(!p.initializer && !p.questionToken && !ts.isRestParameter(p))
    return id(p.name)
  })
  const [rows] = params
  function length(node) {
    assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
    assert.ok(id(node.expression) === rows && id(node.name) === 'length')
    return '|xs|'
  }
  function start(node) {
    const op = operation(node, ['-', '+'])
    return length(node.left) + ' ' + op + ' ' + digit(node.right)
  }

  const statements = fn.body.statements
  assert.equal(statements.length, mention ? 3 : 5)
  let latest = params[1]
  let setup = ''
  if (!mention) {
    const [guard, last] = statements
    assert.ok(ts.isIfStatement(guard) && !guard.elseStatement && ts.isReturnStatement(guard.thenStatement))
    const test = guard.expression
    const op = operation(test, ['===', '!=='])
    setup = `if ${length(test.left)} ${op} ${digit(test.right)} then ${digit(guard.thenStatement.expression)} else
  `
    assert.ok(ts.isVariableStatement(last))
    const [local, read] = binding(last.declarationList, ts.NodeFlags.Const)
    latest = local
    setup += `var latest := xs[${start(projection(read, rows, false))}];
  `
  }
  const [initial, loop, result] = statements.slice(-3)
  assert.ok(ts.isVariableStatement(initial) && ts.isForStatement(loop))
  const [counter, seed] = binding(initial.declarationList, ts.NodeFlags.Let)
  assert.ok(ts.isReturnStatement(result) && id(result.expression) === counter)
  const [index, first] = binding(loop.initializer, ts.NodeFlags.Let)
  assert.equal(new Set([rows, latest, counter, index, status]).size, 5)
  const step = loop.incrementor
  assert.ok(ts.isPostfixUnaryExpression(step) && step.operator === ts.SyntaxKind.MinusMinusToken && id(step.operand) === index)

  // Flatten a conditional increment followed by a break into the same
  // short-circuit test as a for-loop guard. Neither test can write state.
  let bound = loop.condition
  let increment = loop.statement
  let compare
  if (mention) {
    operation(bound, ['&&'])
    compare = bound.right
    bound = bound.left
  } else {
    assert.ok(ts.isBlock(increment) && increment.statements.length === 1)
    const [branch] = increment.statements
    assert.ok(ts.isIfStatement(branch) && ts.isBreakStatement(branch.elseStatement) && !branch.elseStatement.label)
    compare = branch.expression
    increment = branch.thenStatement
  }
  const limit = operation(bound, ['>=', '>'])
  assert.equal(id(bound.left), index)
  const equality = operation(compare, ['===', '!=='])
  assert.equal(id(projection(compare.left, rows, mention)), index)
  assert.equal(id(compare.right), latest)
  assert.ok(ts.isExpressionStatement(increment) && ts.isPostfixUnaryExpression(increment.expression))
  assert.equal(id(increment.expression.operand), counter)
  const delta = increment.expression.operator === ts.SyntaxKind.PlusPlusToken ? '+ 1' : '- 1'

  // An index past the last row is invalid. Give it a negative result so
  // the public nonnegative-length obligations reject any such starting index.
  return `
ghost function ${name}Scan(xs: seq<string>, latest: string, i: int, count: int): int
  decreases i
{
  if i >= |xs| then -1
  else if i ${limit} ${digit(bound.right)} && xs[i] ${equality} latest
  then ${name}Scan(xs, latest, i - 1, count ${delta})
  else count
}

ghost function ${name}Count(xs: seq<string>${mention ? ', latest: string' : ''}): int {
  ${setup}${name}Scan(xs, latest, ${start(first)}, ${digit(seed)})
}
`
}

export function streakProof() {
  for (const { tree } of proofSources([{ file: 'apps/web/src/build-dashboard.ts' }])) {
    const imports = tree.statements.filter(s => ts.isImportDeclaration(s)
      && s.moduleSpecifier.text === './lib/mention-display-status.js' && s.importClause && !s.importClause.isTypeOnly)
    assert.ok(imports.some(s => s.importClause.namedBindings?.elements?.some(
      item => !item.isTypeOnly && !item.propertyName && id(item.name) === status)))
    return scan(tree, false) + scan(tree, true) + readFileSync(new URL('./streak.dfy', import.meta.url), 'utf8')
  }
  throw new Error('Missing dashboard streaks')
}
