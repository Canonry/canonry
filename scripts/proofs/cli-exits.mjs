// Follow a thrown value through the two public classifiers. The class tests
// partition all inputs. Keep the code, exit and status as opaque symbols so
// the check covers every payload, including missing Error instances.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { errorFields, errorMethods } from './error-fields.mjs'
import { proofSources } from './sources.mjs'
import { call, declaration, declarations, imported, name } from './syntax.mjs'

const file = 'packages/canonry/src/cli-error.ts'
const client = 'packages/canonry/src/client.ts'
const decisions = ['exitCodeFor', 'errorCodeFor', 'isEndpointMissing', 'mostSevereExitCode']

function returns(stmt) {
  assert.ok(ts.isReturnStatement(stmt) && stmt.expression)
  return stmt.expression
}

function classify(fn, kind, constants) {
  assert.equal(name(fn.parameters[0].name), 'err')
  assert.ok(!fn.parameters[0].initializer && !fn.parameters[0].dotDotDotToken)
  function matches(n) {
    assert.ok(ts.isBinaryExpression(n))
    if (n.operatorToken.getText() === '||') return matches(n.left) || matches(n.right)
    assert.equal(n.operatorToken.getText(), 'instanceof')
    assert.equal(name(n.left), 'err')
    assert.ok(['AppError', 'CliError'].includes(name(n.right)))
    return name(n.right) === kind
  }
  function value(n) {
    if (ts.isConditionalExpression(n)) return value(matches(n.condition) ? n.whenTrue : n.whenFalse)
    if (ts.isStringLiteral(n)) return n.text
    if (ts.isIdentifier(n)) return constants.get(name(n))
    if (ts.isCallExpression(n)) {
      const [status] = call(n, 'httpExitCode', 1)
      assert.equal(status.getText(), 'err.statusCode')
      assert.equal(kind, 'AppError')
      return Symbol.for('httpExitCode(status)')
    }
    assert.ok(ts.isPropertyAccessExpression(n) && name(n.expression) === 'err' && !n.questionDotToken)
    return Symbol.for(name(n.name))
  }
  for (const stmt of fn.body.statements) {
    if (ts.isReturnStatement(stmt)) return value(returns(stmt))
    assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement)
    if (matches(stmt.expression)) return value(returns(stmt.thenStatement))
  }
  assert.fail('Missing classification for ' + kind)
}

// Only these literal numbers can trigger fallback. A missing property,
// string status or any other non-number cannot match a strict comparison.
function routeFallback(fn) {
  const [guard, read, result] = fn.body.statements
  assert.equal(fn.body.statements.length, 3)
  assert.equal(name(fn.parameters[0].name), 'err')
  assert.ok(!fn.parameters[0].initializer && !fn.parameters[0].dotDotDotToken)
  assert.ok(ts.isIfStatement(guard) && !guard.elseStatement)
  assert.equal(guard.expression.getText(), '!(err instanceof CliError)')
  assert.equal(returns(guard.thenStatement).kind, ts.SyntaxKind.FalseKeyword)
  const [key, value] = declaration(read)
  assert.equal(value.getText(), 'err.details?.httpStatus')
  function statuses(test) {
    assert.ok(ts.isBinaryExpression(test))
    if (test.operatorToken.getText() === '||') return [...statuses(test.left), ...statuses(test.right)]
    assert.equal(test.operatorToken.getText(), '===')
    assert.ok(name(test.left) === key && ts.isNumericLiteral(test.right))
    return [Number(test.right.text)]
  }
  assert.deepEqual(new Set(statuses(returns(result))), new Set([404, 405]))
}

// Short-circuit iteration. Translate both the early return and exhaustion
// from the loop, then prove the independent membership contract by induction.
function batch(fn, constants) {
  const [loop, fallback] = fn.body.statements
  assert.equal(fn.body.statements.length, 2)
  assert.equal(name(fn.parameters[0].name), 'codes')
  assert.ok(!fn.parameters[0].initializer && !fn.parameters[0].dotDotDotToken)
  assert.ok(ts.isForOfStatement(loop) && !loop.awaitModifier)
  assert.equal(loop.initializer.getText(), 'const code')
  assert.equal(name(loop.expression), 'codes')
  const arm = loop.statement
  assert.ok(ts.isIfStatement(arm) && !arm.elseStatement)
  const test = arm.expression
  assert.ok(ts.isBinaryExpression(test) && name(test.left) === 'code')
  assert.equal(test.operatorToken.getText(), '===')
  const number = n => {
    assert.ok(constants.has(name(n)))
    return constants.get(name(n))
  }
  return `
ghost function BatchExit(xs: seq<int>): int
  decreases |xs|
{
  if |xs| == 0 then ${number(returns(fallback))}
  else if xs[0] == ${number(test.right)} then ${number(returns(arm.thenStatement))}
  else BatchExit(xs[1..])
}

lemma BatchRetry(xs: seq<int>)
  ensures BatchExit(xs) == (if 2 in xs then 2 else 1)
  decreases |xs|
{
  if |xs| > 0 {
    BatchRetry(xs[1..]);
    assert xs == [xs[0]] + xs[1..];
  }
}
`
}

// Start at the rejection arm. Transport and body parsing still have real
// response checks. No spread may replace the exit after the status binding.
function transports(tree, sites) {
  imported(tree, './cli-error.js', 'CliError', 'httpExitCode')
  imported(tree, './client-reliability.js', 'httpErrorDetails')
  const api = tree.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === 'ApiClient')
  for (const [method, guard, response] of [
    ['invoke', 'result.error !== undefined && result.error !== null', 'result.response'],
    ['streamPost', '!res.ok || !res.body', 'res'],
    ['downloadResultsExport', '!res.ok', 'res'],
  ]) {
    const fn = api.members.find(m => ts.isMethodDeclaration(m) && m.name.text === method)
    sites.push({ file: client, start: fn.getStart() })
    const branch = fn.body.statements.find(s => ts.isIfStatement(s) && s.expression.getText() === guard)
    // Permit the raw body read and local projections before the throw,
    // never a second conditional exit with a different status policy.
    const steps = branch.thenStatement.statements
    const end = steps.at(-1)
    function noExit(node) {
      assert.ok(!ts.isThrowStatement(node) && !ts.isReturnStatement(node)
        && !ts.isIfStatement(node) && !ts.isSwitchStatement(node) && !ts.isFunctionLikeDeclaration(node), method)
      node.forEachChild(noExit)
    }
    for (const step of steps.slice(0, -1)) {
      assert.ok(ts.isVariableStatement(step) || ts.isTryStatement(step))
      noExit(step)
    }
    assert.ok(end && ts.isThrowStatement(end), method)
    const error = end.expression
    assert.ok(ts.isNewExpression(error) && name(error.expression) === 'CliError' && error.arguments.length === 1)
    const [options] = error.arguments
    assert.ok(ts.isObjectLiteralExpression(options))
    const fields = options.properties.map(p => name(p.name))
    assert.deepEqual(fields.sort(), ['code', 'details', 'exitCode', 'message'])
    const exit = options.properties.find(p => p.name.text === 'exitCode')
    const [input] = call(exit.initializer, 'httpExitCode', 1)
    assert.equal(input.getText(), response + '.status', method)
    const fieldsFrom = options.properties.find(p => p.name.text === 'details').initializer
    assert.ok(ts.isCallExpression(fieldsFrom), method + ' must preserve Retry-After and request IDs')
    const [details, received] = call(fieldsFrom, 'httpErrorDetails', 2)
    assert.equal(details.getText(), (method === 'downloadResultsExport' ? 'error' : 'errorObj') + '?.details')
    assert.equal(received.getText(), response, method)
  }
}

function checkCliFields(cls) {
  const methods = errorMethods(cls)
  assert.equal(methods.length, 1)
  const [ctor] = methods
  assert.ok(ts.isConstructorDeclaration(ctor) && ctor.parameters.length === 1)
  const [input] = ctor.parameters
  assert.ok(!input.initializer && !input.dotDotDotToken && !input.modifiers?.length)
  function project(node) {
    if (ts.isStringLiteral(node)) return node.text
    if (ts.isBinaryExpression(node)) {
      assert.equal(node.operatorToken.getText(), '??')
      assert.equal(name(node.right), 'EXIT_USER_ERROR')
      return [project(node.left), 1]
    }
    assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
    assert.equal(name(node.expression), name(input.name))
    return Symbol.for(name(node.name))
  }
  assert.deepEqual(errorFields(ctor, project), {
    name: 'CliError', message: Symbol.for('message'), code: Symbol.for('code'),
    displayMessage: Symbol.for('displayMessage'), details: Symbol.for('details'),
    exitCode: [Symbol.for('exitCode'), 1],
  })
  return ctor
}

export function exitModel() {
  const sites = []
  let program
  for (const { tree, rule } of proofSources([{ file: client }, { file }])) {
    if (rule.file === client) {
      transports(tree, sites)
      continue
    }
    imported(tree, '@canonry/canonry-contracts', 'AppError')
    const constants = new Map([['EXIT_USER_ERROR', 1], ['EXIT_SYSTEM_ERROR', 2]])
    for (const [id, value] of constants) {
      assert.equal(declarations(tree).get(id), 1)
      const variable = tree.statements.filter(n => ts.isVariableStatement(n) && (n.declarationList.flags & ts.NodeFlags.Const))
        .flatMap(n => [...n.declarationList.declarations]).find(n => n.name.text === id)
      assert.equal(variable.initializer.getText(), String(value), id)
    }
    for (const id of ['CliError', 'httpExitCode']) assert.equal(declarations(tree).get(id), 1)
    const cli = tree.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'CliError')
    sites.push({ file, start: checkCliFields(cli).getStart() })
    for (const id of decisions) {
      assert.equal(declarations(tree).get(id), 1)
      const fn = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === id)
      sites.push({ file, start: fn.getStart() })
      assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
      assert.equal(fn.parameters.length, 1)
      if (id === 'mostSevereExitCode') program = batch(fn, constants)
      else if (id === 'isEndpointMissing') routeFallback(fn)
      else for (const [kind, code, exit] of [
        ['CliError', Symbol.for('code'), Symbol.for('exitCode')],
        ['AppError', Symbol.for('code'), Symbol.for('httpExitCode(status)')],
        ['unknown', 'CLI_ERROR', 2],
      ]) assert.equal(classify(fn, kind, constants), id === 'errorCodeFor' ? code : exit, id + ' ' + kind)
    }
  }
  return { sites, program }
}
