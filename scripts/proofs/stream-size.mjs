// Byte accounting starts with chunks returned by the response reader. It
// includes framing and partial UTF-8 input even if no event could be decoded.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { MAX_STORED_RAW_BYTES } from '../../packages/provider-answer-services/src/core/evidence.ts'
import { MAX_RESPONSE_BYTES } from '../../packages/provider-answer-services/src/core/http.ts'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, name } from './syntax.mjs'

const core = 'packages/provider-answer-services/src/core/'
export const rawStorage = { file: core + 'evidence.ts', name: 'boundRawResponse' }

function body(scope, key) {
  const fns = scope.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === key)
  assert.equal(fns.length, 1, key)
  return fns[0].body
}

function unique(items, type) {
  const found = [...items].filter(type)
  assert.equal(found.length, 1)
  return found[0]
}

function comparison(n, limit, bytes) {
  assert.ok(ts.isBinaryExpression(n))
  assert.equal(name(n.left), 'bytes')
  assert.equal(name(n.right), limit)
  const op = n.operatorToken.getText()
  assert.ok(['<=', '<', '>', '>='].includes(op) && Number.isSafeInteger(bytes))
  return 'bytes ' + op + ' ' + bytes
}

function uses(scope, symbols, allowed, returns) {
  function visit(n) {
    if (ts.isIdentifier(n) && symbols.includes(n.text)) assert.ok(allowed.has(n), n.parent.getText())
    if (returns && ts.isReturnStatement(n)) assert.ok(returns.includes(n))
    n.forEachChild(visit)
  }
  visit(scope)
}

function variable(block, key) {
  return unique(block.statements.filter(ts.isVariableStatement)
    .flatMap(s => [...s.declarationList.declarations]), d => d.name.text === key)
}

function counter(block, loop, cancel, interrupted) {
  assert.ok(!loop.initializer && !loop.condition && !loop.incrementor && ts.isBlock(loop.statement))
  const [chunk, finished, update, guard] = loop.statement.statements
  const reader = variable(block, 'reader')
  assert.equal(reader.initializer.getText(), 'response.body.getReader()')
  const total = variable(block, 'bytes')
  assert.ok(ts.isNumericLiteral(total.initializer) && total.initializer.text === '0')
  assert.equal(chunk.getText(), 'const { done, value } = await reader.read()')
  assert.ok(ts.isIfStatement(finished) && !finished.elseStatement && ts.isBreakStatement(finished.thenStatement))
  assert.equal(name(finished.expression), 'done')
  assert.ok(ts.isExpressionStatement(update) && ts.isBinaryExpression(update.expression))
  assert.equal(update.expression.operatorToken.kind, ts.SyntaxKind.PlusEqualsToken)
  assert.equal(name(update.expression.left), 'bytes')
  assert.equal(update.expression.right.getText(), 'value.byteLength')
  assert.ok(ts.isIfStatement(guard) && !guard.elseStatement)
  if (interrupted) assert.ok(ts.isThrowStatement(guard.thenStatement))
  else {
    assert.equal(guard.thenStatement.statements.length, 2)
    assert.ok(ts.isThrowStatement(guard.thenStatement.statements[1]))
  }
  assert.equal(cancel.getText(), 'await reader.cancel().catch(() => undefined)')
  const empty = unique(block.statements, s => ts.isIfStatement(s) && s.expression.getText() === '!response.body')
  const early = empty.thenStatement
  assert.ok(!empty.elseStatement && ts.isReturnStatement(early))
  const zero = unique(early.expression.properties, p => p.name?.text === 'bytes')
  assert.ok(ts.isPropertyAssignment(zero) && ts.isNumericLiteral(zero.initializer) && zero.initializer.text === '0')
  assert.ok(early.end < reader.pos && reader.end < loop.pos && total.end < loop.pos)
  const result = block.statements.at(-1)
  assert.ok(ts.isReturnStatement(result) && ts.isObjectLiteralExpression(result.expression))
  const bytes = unique(result.expression.properties, p => p.name?.text === 'bytes')
  assert.ok(ts.isShorthandPropertyAssignment(bytes))
  for (const ret of [early, result]) {
    assert.ok(ret.expression.properties.every(p => p.name && ts.isIdentifier(p.name)))
  }
  const allowed = new Set([zero.name, total.name, update.expression.left, guard.expression.left,
    interrupted, bytes.name])
  uses(block, ['bytes'], allowed, [early, result])
  // Neither reader may escape or consume an extra chunk between updates.
  function readerUse(n) {
    if (ts.isIdentifier(n) && n.text === 'reader') {
      assert.ok(n === reader.name || (n.pos >= chunk.pos && n.end <= chunk.end)
        || (n.pos >= cancel.pos && n.end <= cancel.end))
    }
    n.forEachChild(readerUse)
  }
  readerUse(block)
  return comparison(guard.expression, 'MAX_RESPONSE_BYTES', MAX_RESPONSE_BYTES)
}

function entry(tree, api, target, arity) {
  const statements = body(tree, api).statements
  assert.ok(statements.length === 1 && ts.isReturnStatement(statements[0]))
  const [attempt] = call(statements[0].expression, 'withRetry', 2)
  assert.ok(ts.isArrowFunction(attempt) && !attempt.modifiers && !attempt.parameters.length)
  call(attempt.body, target, arity)
}

function jsonMeter(tree) {
  entry(tree, 'requestJson', 'fetchJsonOnce', 4)
  const block = body(tree, 'readBounded')
  const loop = unique(block.statements, ts.isForStatement)
  const cancel = loop.statement.statements[3].thenStatement.statements[0]
  const send = body(tree, 'fetchJsonOnce')
  const capture = unique(send.statements, s => ts.isVariableStatement(s) && s.declarationList.declarations[0].name.elements)
  assert.equal(capture.getText(), 'const { text, bytes } = await readBounded(response)')
  const result = send.statements.at(-1)
  assert.equal(result.getText(), 'return { body, requestId: requestIdOf(response), bytes }')
  uses(send, ['bytes'], new Set([capture.declarationList.declarations[0].name.elements[1].name,
    result.expression.properties[2].name]), [result])
  return counter(block, loop, cancel)
}

function meter(tree) {
  entry(tree, 'requestStream', 'fetchStreamOnce', 5)
  const block = body(tree, 'fetchStreamOnce')
  const read = unique(block.statements, ts.isTryStatement)
  const [labeled] = read.tryBlock.statements
  assert.ok(ts.isLabeledStatement(labeled) && ts.isForStatement(labeled.statement))
  const [interrupted] = read.catchClause.block.statements
  assert.ok(ts.isIfStatement(interrupted) && ts.isThrowStatement(interrupted.thenStatement))
  assert.equal(interrupted.expression.getText(), '!signal.aborted')
  const error = interrupted.thenStatement.expression
  assert.ok(ts.isNewExpression(error) && name(error.expression) === 'AnswerServiceStreamError')
  const cls = unique(tree.statements, s => ts.isClassDeclaration(s) && s.name.text === name(error.expression))
  const ctor = unique(cls.members, ts.isConstructorDeclaration)
  const index = ctor.parameters.findIndex(p => p.name.text === 'bytes')
  assert.ok(index >= 0 && ctor.parameters[index].modifiers.some(m => m.kind === ts.SyntaxKind.ReadonlyKeyword))
  assert.ok(!error.arguments.some(ts.isSpreadElement) && name(error.arguments[index]) === 'bytes')
  assert.equal(cls.members.length, 1)
  assert.deepEqual(ctor.body.statements.map(s => s.getText()), [
    'super(`${service} stream failed after it began: ${cause}`)', "this.name = 'AnswerServiceStreamError'",
  ])
  return counter(block, labeled.statement, read.finallyBlock.statements[0], error.arguments[index])
}

// Do not allow the source record to escape or be modified before forwarding.
function projections(block, id, allowed) {
  function visit(n) {
    if (ts.isIdentifier(n) && n.text === id) {
      if (allowed.has(n)) return
      const field = n.parent
      assert.ok(ts.isPropertyAccessExpression(field) && field.expression === n)
      const parent = field.parent
      assert.ok((ts.isBinaryExpression(parent) && parent.right === field && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)
        || ts.isSpreadElement(parent) || ts.isPropertyAssignment(parent) || ts.isCallExpression(parent) && parent.arguments.includes(field))
    }
    n.forEachChild(visit)
  }
  visit(block)
}

function forward(tree) {
  for (const [module, target] of [['./http.js', 'requestJson'], ['./http.js', 'requestStream'], ['./http.js', 'AnswerServiceStreamError'], ['./evidence.js', 'boundRawResponse']]) {
    assert.ok(tree.statements.some(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === module
      && !s.importClause.isTypeOnly && s.importClause.namedBindings.elements.some(spec =>
        spec.name.text === target && !spec.propertyName && !spec.isTypeOnly)))
  }
  const execute = body(body(tree, 'createAnswerServiceAdapter'), 'execute')
  const stream = unique(execute.statements, s => ts.isIfStatement(s) && s.expression.getText() === "profile.transport === 'sse'")
  const read = unique(stream.thenStatement.statements, ts.isTryStatement)
  const [source, request] = declaration(read.tryBlock.statements[0])
  assert.ok(ts.isAwaitExpression(request))
  call(request.expression, 'requestStream', 5)
  const caught = name(read.catchClause.variableDeclaration.name)
  const guard = read.catchClause.block.statements[0]
  assert.ok(ts.isIfStatement(guard) && ts.isThrowStatement(guard.thenStatement))
  assert.equal(guard.expression.getText(), '!(' + caught + ' instanceof AnswerServiceStreamError)')
  const total = variable(execute, 'bytes')
  assert.ok(!total.initializer && total.end <= stream.pos)
  const allowed = new Set([total.name])
  assert.equal(name(guard.thenStatement.expression), caught)
  const response = variable(stream.elseStatement, 'response')
  assert.ok(ts.isAwaitExpression(response.initializer))
  call(response.initializer.expression, 'requestJson', 4)
  projections(read.tryBlock, source, new Set([variable(read.tryBlock, source).name]))
  projections(read.catchClause.block, caught, new Set([guard.expression.operand.expression.left, guard.thenStatement.expression]))
  projections(stream.elseStatement, 'response', new Set([response.name]))
  for (const [block, key] of [[read.tryBlock, source], [read.catchClause.block, caught], [stream.elseStatement, 'response']]) {
    const s = block.statements.at(-1)
    assert.ok(ts.isExpressionStatement(s) && ts.isBinaryExpression(s.expression))
    assert.equal(s.expression.operatorToken.kind, ts.SyntaxKind.EqualsToken)
    assert.equal(name(s.expression.left), 'bytes')
    assert.equal(s.expression.right.getText(), key + '.bytes')
    allowed.add(s.expression.left)
    allowed.add(s.expression.right.name)
  }
  const stored = unique(execute.statements.filter(ts.isVariableStatement)
    .flatMap(s => [...s.declarationList.declarations]), d => d.name.text === 'stored')
  const args = call(stored.initializer, 'boundRawResponse', 2)
  assert.deepEqual(args.map(name), ['raw', 'bytes'])
  allowed.add(args[1])
  assert.ok(stored.pos > stream.end)
  uses(execute, ['bytes'], allowed)
}

function storage(tree) {
  const block = body(tree, rawStorage.name)
  assert.deepEqual(block.parent.parameters.map(p => name(p.name)), ['raw', 'bytes'])
  assert.equal(block.statements.length, 2)
  const [keep, reject] = block.statements
  assert.ok(ts.isIfStatement(keep) && !keep.elseStatement && ts.isReturnStatement(keep.thenStatement))
  assert.equal(keep.thenStatement.expression.getText(), '{ raw, truncated: false }')
  assert.ok(ts.isReturnStatement(reject) && ts.isObjectLiteralExpression(reject.expression))
  const fields = reject.expression.properties
  assert.equal(fields.length, 2)
  assert.equal(fields[1].getText(), 'truncated: true')
  assert.ok(ts.isPropertyAssignment(fields[0]) && name(fields[0].name) === 'raw')
  const marker = fields[0].initializer
  assert.ok(ts.isObjectLiteralExpression(marker) && marker.properties.length === 3)
  assert.deepEqual(marker.properties.slice(0, 2).map(p => p.getText()), ['truncated: true', 'originalBytes: bytes'])
  const note = marker.properties[2]
  assert.ok(ts.isPropertyAssignment(note) && name(note.name) === 'note')
  assert.ok(ts.isTemplateExpression(note.initializer))
  assert.deepEqual(note.initializer.templateSpans.map(s => name(s.expression)), ['MAX_STORED_RAW_BYTES'])
  return comparison(keep.expression, 'MAX_STORED_RAW_BYTES', MAX_STORED_RAW_BYTES)
}

export function streamSizeProof() {
  let reject
  let jsonReject
  let keep
  for (const { tree, rule } of proofSources([{ file: core + 'http.ts' }, { file: core + 'adapter.ts' }, rawStorage])) {
    const http = rule.file.endsWith('/http.ts')
    const symbols = rule === rawStorage ? ['MAX_STORED_RAW_BYTES']
      : http ? ['MAX_RESPONSE_BYTES', 'fetchJsonOnce', 'fetchStreamOnce', 'readBounded', 'AnswerServiceStreamError', 'withRetry']
        : ['requestJson', 'requestStream', 'AnswerServiceStreamError', 'boundRawResponse']
    for (const id of symbols) assert.equal(declarations(tree).get(id), 1, id)
    if (rule === rawStorage) keep = storage(tree)
    else if (http) {
      reject = meter(tree)
      jsonReject = jsonMeter(tree)
    }
    else forward(tree)
  }
  return `
lemma StreamByteLimits(chunks: seq<int>, add: (int, int) -> int)
  ensures (SafePrefixes(chunks) &&
    (forall a, b :: InSafeRange(a) && InSafeRange(b) && InSafeRange(a+b) ==> add(a,b) == a+b)) ==>
    (var bytes := FoldForward(chunks, 0, add);
     bytes == ProjectionSum(chunks) &&
     ((${jsonReject}) <==> ProjectionSum(chunks) > 8388608) &&
     ((${reject}) <==> ProjectionSum(chunks) > 8388608) &&
     ((${keep}) <==> ProjectionSum(chunks) <= 1048576))
{
  ExactReduction(chunks, add);
}
`
}
