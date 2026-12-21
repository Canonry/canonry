// Trust standard JSON.stringify on arrays of strings and null. JSON parsing
// recovers both values in order, so serialized equality is tuple equality.
// Check that the production encoder is precisely in this domain and compare
// each actual projection against an independently chosen provider/model pair.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'

const trends = 'packages/intelligence/src/provider-trends.ts'
const scores = 'packages/intelligence/src/provider-scores.ts'
const overview = 'packages/api-routes/src/composites.ts'
const timeline = 'packages/api-routes/src/history.ts'

function name(node) {
  assert.ok(ts.isIdentifier(node))
  return node.text
}

function call(node, owner, member, arity) {
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken)
  const target = node.expression
  if (owner) {
    assert.ok(ts.isPropertyAccessExpression(target) && !target.questionDotToken)
    assert.equal(name(target.expression), owner)
    assert.equal(name(target.name), member)
  } else assert.equal(name(target), member)
  assert.equal(node.arguments.length, arity)
  return [...node.arguments]
}

// Each symbol denotes a nullable string. In an array JSON converts undefined
// to null. The only additional projection we support is coalescing to null.
// Reject concatenation, sentinels, other fallbacks and computed properties.
function project(node, bindings, item) {
  if (ts.isBinaryExpression(node)) {
    assert.equal(node.operatorToken.kind, ts.SyntaxKind.QuestionQuestionToken)
    assert.equal(node.right.kind, ts.SyntaxKind.NullKeyword)
    return project(node.left, bindings, item)
  }
  if (ts.isPropertyAccessExpression(node)) {
    assert.ok(item && !node.questionDotToken && name(node.expression) === item)
    const key = name(node.name)
    assert.ok(key === 'provider' || key === 'model')
    return key
  }
  const key = bindings.get(name(node))
  assert.ok(key)
  return key
}

function encoder(fn) {
  assert.ok(fn.modifiers?.length === 1 && fn.modifiers[0].kind === ts.SyntaxKind.ExportKeyword)
  assert.ok(!fn.asteriskToken && fn.parameters.length === 2 && fn.body.statements.length === 1)
  const params = new Map(fn.parameters.map((p, i) => {
    assert.ok(!p.initializer && !p.dotDotDotToken && !p.questionToken)
    return [name(p.name), 'arg' + i]
  }))
  const [output] = fn.body.statements
  assert.ok(ts.isReturnStatement(output))
  const [tuple] = call(output.expression, 'JSON', 'stringify', 1)
  assert.ok(ts.isArrayLiteralExpression(tuple) && tuple.elements.length === 2)
  return tuple.elements.map(value => project(value, params))
}

function loopItem(block) {
  const loop = block.parent
  assert.ok(ts.isForOfStatement(loop) && !loop.awaitModifier)
  assert.ok(ts.isVariableDeclarationList(loop.initializer) && (loop.initializer.flags & ts.NodeFlags.Const))
  assert.equal(loop.initializer.declarations.length, 1)
  return name(loop.initializer.declarations[0].name)
}

function declaration(node) {
  assert.ok(ts.isVariableStatement(node) && (node.declarationList.flags & ts.NodeFlags.Const))
  assert.equal(node.declarationList.declarations.length, 1)
  const [d] = node.declarationList.declarations
  return [name(d.name), d.initializer]
}

// Follow the key through the grouped score and per-run trend Map accesses.
// Resolve the two score locals back to their snapshot fields.
function group(site, owner) {
  const block = site.parent.parent.parent.parent
  assert.ok(ts.isBlock(block))
  const item = loopItem(block)
  const statements = block.statements
  const at = statements.indexOf(site.parent.parent.parent)
  const bindings = new Map()
  for (const statement of statements.slice(0, at)) {
    const [key, value] = declaration(statement)
    bindings.set(key, project(value, bindings, item))
  }
  const [key, initializer] = declaration(statements[at])
  assert.ok(initializer === site)
  const [entry, lookup] = declaration(statements[at + 1])
  assert.ok(ts.isBinaryExpression(lookup) && lookup.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  assert.equal(name(call(lookup.left, owner, 'get', 1)[0]), key)
  const write = statements[owner === 'modelGroups' ? statements.length - 1 : at + 2]
  assert.ok(ts.isExpressionStatement(write))
  assert.deepEqual(call(write.expression, owner, 'set', 2).map(name), [key, entry])
  return { item, bindings }
}

// The timeline builds a separate model bucket per resolved query. Check
// the internal key only. Public modelRuns labels are encoded later.
function timelineGroup(site) {
  const statement = site.parent.parent.parent
  const block = statement.parent
  const row = loopItem(block)
  const at = block.statements.indexOf(statement)
  const [key, initializer] = declaration(statement)
  assert.ok(initializer === site)
  const [list, lookup] = declaration(block.statements[at + 1])
  assert.equal(name(call(lookup, 'byModel', 'get', 1)[0]), key)
  const branch = block.statements[at + 2]
  assert.ok(ts.isIfStatement(branch) && name(branch.expression) === list)
  assert.ok(ts.isExpressionStatement(branch.thenStatement) && ts.isExpressionStatement(branch.elseStatement))
  const item = name(call(branch.thenStatement.expression, list, 'push', 1)[0])
  const [target, initial] = call(branch.elseStatement.expression, 'byModel', 'set', 2)
  assert.equal(name(target), key)
  assert.ok(ts.isArrayLiteralExpression(initial) && initial.elements.length === 1 && name(initial.elements[0]) === item)
  const locals = block.statements.slice(0, at).filter(ts.isVariableStatement)
    .flatMap(s => [...s.declarationList.declarations])
  const source = locals.find(d => d.name.text === item)
  assert.ok(source && (source.parent.flags & ts.NodeFlags.Const))
  const value = source.initializer
  assert.ok(ts.isObjectLiteralExpression(value) && value.properties.length === 2)
  const [spread, attribution] = value.properties
  assert.ok(ts.isSpreadAssignment(spread) && name(spread.expression) === row)
  assert.ok(ts.isShorthandPropertyAssignment(attribution) && name(attribution.name) === 'resolvedQueryId')
  const map = locals.find(d => d.name.text === 'byModel')
  assert.equal(name(call(map.initializer, 'rawByQueryModel', 'get', 1)[0]), name(attribution.name))
  return { item, bindings: new Map() }
}

function caller(site, fn) {
  let item
  const bindings = new Map()
  if (fn === 'historyRoutes') return timelineGroup(site)
  if (fn === 'buildProviderScores' || fn === 'buildProviderTrends') {
    return group(site, fn === 'buildProviderScores' ? 'modelGroups' : 'perKey')
  }
  if (fn === 'collectProviderKeys') {
    const [element] = call(site.parent, 'keys', 'add', 1)
    assert.ok(element === site)
    assert.ok(ts.isExpressionStatement(site.parent.parent))
    item = loopItem(site.parent.parent.parent)
  } else {
    assert.equal(fn, 'overview')
    const [key] = call(site.parent, 'providerTrends', 'get', 1)
    assert.ok(key === site)
    let callback = site
    while (callback && !ts.isArrowFunction(callback)) callback = callback.parent
    assert.ok(callback && callback.parameters.length === 1)
    assert.ok(call(callback.parent, 'providerScoresBase', 'map', 1)[0] === callback)
    item = name(callback.parameters[0].name)
  }
  return { item, bindings }
}

function sites(tree, file) {
  const projections = new Map()
  let tuple
  let wire
  let imported = false
  function visit(node) {
    if (['JSON', 'Map', 'encodeURIComponent'].includes(node.name?.text) && (ts.isImportSpecifier(node) || ts.isImportClause(node)
      || ts.isNamespaceImport(node) || ts.isVariableDeclaration(node) || ts.isParameterDeclaration(node)
      || ts.isBindingElement(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node))) {
      assert.fail('Shadowed built-in ' + node.name.text)
    }
    if (ts.isIdentifier(node) && node.text === 'providerKey') {
      const parent = node.parent
      if (ts.isFunctionDeclaration(parent)) {
        assert.ok(file === trends && parent.parent === tree && !tuple)
        tuple = encoder(parent)
      } else if (ts.isImportSpecifier(parent)) {
        assert.ok(file !== trends && !imported && !parent.propertyName && !parent.isTypeOnly && !parent.parent.parent.isTypeOnly)
        assert.equal(parent.parent.parent.parent.moduleSpecifier.text,
          file === scores ? './provider-trends.js' : '@canonry/canonry-intelligence')
        imported = true
      } else {
        const args = call(parent, null, 'providerKey', 2)
        let owner = parent
        while (owner && !ts.isFunctionDeclaration(owner)) owner = owner.parent
        const fn = name(owner.name)
        const { item, bindings } = caller(parent, fn)
        if (fn === 'historyRoutes') wire = wireClaims(parent)
        assert.ok(!projections.has(fn))
        projections.set(fn, args.map(arg => project(arg, bindings, item)))
      }
    }
    node.forEachChild(visit)
  }
  visit(tree)
  assert.ok(file === trends ? tuple : imported)
  const expected = file === trends ? ['buildProviderTrends', 'collectProviderKeys']
    : [file === scores ? 'buildProviderScores' : file === timeline ? 'historyRoutes' : 'overview']
  assert.deepEqual([...projections.keys()].sort(), expected)
  return { tuple, projections, wire }
}

export function modelKeyClaims() {
  const files = [trends, scores, overview, timeline].map(file => ({ file }))
  let tuple
  const claims = []
  for (const { tree, rule } of proofSources(files)) {
    const extracted = sites(tree, rule.file)
    if (rule.file === trends) tuple = extracted.tuple
    if (rule.file === timeline) claims.push(...extracted.wire)
    for (const [fn, [arg0, arg1]] of extracted.projections) {
      const [first, second] = tuple.map(slot => ({ arg0, arg1 })[slot])
      // Compare this encoding with the canonical [otherProvider, otherModel]
      // using independent strings, including empty strings, delimiters and
      // the literal "unknown". Null and omission are a single absent model.
      const absent = field => field === 'model' ? '(or missing isNull)' : 'false'
      const variables = {
        provider: 'String', model: 'String', missing: 'Bool', isNull: 'Bool',
        otherProvider: 'String', otherModel: 'String', otherMissing: 'Bool', otherNull: 'Bool',
      }
      claims.push({
        name: 'modelKey.' + fn,
        variables,
        actual: `(and (not ${absent(first)}) (= ${first} otherProvider)
          (= ${absent(second)} (or otherMissing otherNull))
          (or ${absent(second)} (= ${second} otherModel)))`,
        expected: `(and (= provider otherProvider)
          (ite (and (not missing) (not isNull))
            (and (not otherMissing) (not otherNull) (= model otherModel))
            (or otherMissing otherNull)))`,
      })
    }
  }
  assert.equal(claims.length, 10)
  return claims
}

// Owner election visits every distinct internal key once. In either pass the
// first answer identifies the whole nonempty bucket built by timelineGroup.
function entries(loop, count) {
  assert.ok(ts.isForOfStatement(loop) && !loop.awaitModifier && name(loop.expression) === 'byModel')
  assert.ok(ts.isVariableDeclarationList(loop.initializer) && (loop.initializer.flags & ts.NodeFlags.Const))
  assert.equal(loop.initializer.declarations.length, 1)
  const [binding] = loop.initializer.declarations
  assert.ok(ts.isArrayBindingPattern(binding.name) && !binding.initializer)
  const [key, group] = binding.name.elements.map(bindingName)
  assert.equal(binding.name.elements.length, 2)
  assert.equal(key, 'key')
  assert.ok(ts.isBlock(loop.statement) && loop.statement.statements.length === count)
  const [head, label, ...rest] = loop.statement.statements
  assert.ok(ts.isVariableStatement(head) && (head.declarationList.flags & ts.NodeFlags.Const))
  assert.equal(head.declarationList.declarations.length, 1)
  const [row] = head.declarationList.declarations
  assert.ok(ts.isObjectBindingPattern(row.name) && ts.isNonNullExpression(row.initializer))
  assert.deepEqual(row.name.elements.map(bindingName).sort(), ['model', 'provider'])
  const access = row.initializer.expression
  assert.ok(ts.isElementAccessExpression(access) && !access.questionDotToken && name(access.expression) === group)
  assert.ok(ts.isNumericLiteral(access.argumentExpression) && access.argumentExpression.text === '0')
  const [id, template] = declaration(label)
  assert.ok(id === 'label' && ts.isTemplateExpression(template) && template.head.text === '' && template.templateSpans.length === 2)
  const [provider, model] = template.templateSpans
  assert.equal(name(provider.expression), 'provider')
  assert.equal(provider.literal.text, ':')
  assert.equal(model.literal.text, '')
  const fallback = model.expression
  assert.ok(ts.isBinaryExpression(fallback) && fallback.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  assert.ok(name(fallback.left) === 'model' && ts.isStringLiteral(fallback.right) && fallback.right.text === 'unknown')
  return { group, rest, missingSuffix: provider.literal.text + fallback.right.text }
}

function bindingName(field) {
  assert.ok(ts.isBindingElement(field) && !field.dotDotDotToken && !field.initializer && !field.propertyName)
  return name(field.name)
}

function shorthand(node) {
  assert.ok(ts.isShorthandPropertyAssignment(node) && !node.objectAssignmentInitializer)
  return name(node.name)
}

function ungroup(node) {
  return ts.isParenthesizedExpression(node) ? ungroup(node.expression) : node
}

function member(node, object, field) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  assert.equal(name(node.expression), object)
  assert.equal(name(node.name), field)
}

// Keys are represented by their ranks in JavaScript's total string order.
// Prove one induction step against any prior entry. A selected owner must
// belong to the bucket, precede the incoming key and remain no worse than
// every earlier row. Two absent models with one label have identical providers.
function ownerClaims(loop) {
  const { rest: [read, branch], missingSuffix } = entries(loop, 4)
  const [owner, lookup] = declaration(read)
  assert.equal(owner, 'owner')
  assert.equal(name(call(lookup, 'owners', 'get', 1)[0]), 'label')
  assert.ok(ts.isIfStatement(branch) && !branch.elseStatement && ts.isBlock(branch.thenStatement))
  assert.equal(branch.thenStatement.statements.length, 1)
  const [write] = branch.thenStatement.statements
  assert.ok(ts.isExpressionStatement(write))
  const [index, record] = call(write.expression, 'owners', 'set', 2)
  assert.ok(name(index) === 'label' && ts.isObjectLiteralExpression(record))
  assert.deepEqual(record.properties.map(shorthand).sort(), ['key', 'model'])

  const safe = []
  function lower(node, path) {
    node = ungroup(node)
    if (ts.isPrefixUnaryExpression(node)) {
      assert.ok(node.operator === ts.SyntaxKind.ExclamationToken && name(node.operand) === owner)
      return '(not present)'
    }
    assert.ok(ts.isBinaryExpression(node))
    const op = node.operatorToken.getText()
    if (op === '&&' || op === '||') {
      const left = lower(node.left, path)
      const right = lower(node.right, '(and ' + path + ' ' + (op === '&&' ? left : '(not ' + left + ')') + ')')
      return '(' + (op === '&&' ? 'and' : 'or') + ' ' + left + ' ' + right + ')'
    }
    if (node.right.kind === ts.SyntaxKind.NullKeyword) {
      let missing = 'missing'
      if (ts.isPropertyAccessExpression(node.left)) {
        member(node.left, owner, 'model')
        safe.push('(=> ' + path + ' present)')
        missing = 'ownerMissing'
      } else assert.equal(name(node.left), 'model')
      assert.ok(op === '===' || op === '!==')
      return op === '===' ? missing : '(not ' + missing + ')'
    }
    assert.equal(name(node.left), 'key')
    member(node.right, owner, 'key')
    safe.push('(=> ' + path + ' present)')
    assert.ok(['<', '>', '<=', '>='].includes(op))
    return '(' + op + ' incoming incumbent)'
  }
  const choose = lower(branch.expression, 'true')
  return [{
    name: 'modelKey.missingOwnerUnique',
    variables: { provider: 'String', otherProvider: 'String' },
    actual: `(= (str.++ provider "${missingSuffix}") (str.++ otherProvider "${missingSuffix}"))`,
    expected: '(= provider otherProvider)',
  }, {
    name: 'modelKey.ownerMinimum',
    variables: { present: 'Bool', missing: 'Bool', ownerMissing: 'Bool', incoming: 'Int', incumbent: 'Int', prior: 'Int' },
    actual: `(let ((take ${choose}))
      (let ((winner (ite take incoming incumbent)) (noModel (ite take missing ownerMissing)))
        (and ${safe.join(' ')} (or present take)
          (= noModel (or missing (and present ownerMissing)))
          (=> (not noModel) (and (<= winner incoming)
            (=> (and present (<= incumbent prior)) (<= winner prior)))))))`,
    expected: 'true',
  }]
}

function assignment(node, op) {
  assert.ok(ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression))
  const write = node.expression
  assert.equal(write.operatorToken.getText(), op)
  return [write.left, write.right]
}

function storeAt(node, target) {
  const [index, value] = assignment(node, '=')
  assert.ok(ts.isElementAccessExpression(index) && !index.questionDotToken)
  assert.equal(name(index.expression), target)
  assert.equal(name(index.argumentExpression), 'wireKey')
  return value
}

function metadata(node) {
  node = ungroup(node)
  if (ts.isCallExpression(node)) {
    const method = node.expression
    assert.ok(ts.isPropertyAccessExpression(method) && !node.questionDotToken && name(method.name) === 'includes')
    const model = name(method.expression) === 'model'
    if (!model) assert.equal(name(method.expression), 'provider')
    assert.equal(Boolean(method.questionDotToken), model)
    assert.ok(node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === ':')
    return model ? '(and (not missing) (str.contains model ":"))' : '(str.contains provider ":")'
  }
  assert.ok(ts.isBinaryExpression(node))
  const op = node.operatorToken.getText()
  if (op === '||' || op === '&&') {
    return '(' + (op === '||' ? 'or' : 'and') + ' ' + metadata(node.left) + ' ' + metadata(node.right) + ')'
  }
  assert.ok(op === '===' || op === '!==')
  let equality
  if (ts.isStringLiteral(node.right)) {
    assert.equal(name(node.left), 'model')
    assert.equal(node.right.text, 'unknown')
    equality = '(and (not missing) (= model "unknown"))'
  } else {
    assert.equal(name(node.left), 'wireKey')
    assert.equal(name(node.right), 'label')
    equality = '(not encoded)'
  }
  return op === '===' ? equality : '(not ' + equality + ')'
}

// Standard encodeURIComponent on a well-formed JSON tuple is injective and
// contains no literal colon. Its %5B prefix also rules out __proto__. Thus
// an encoded key and a legacy label inhabit disjoint sets of object keys.
function writeClaims(loop) {
  const { group, rest: [selection, branch, write] } = entries(loop, 5)
  const [wire, value] = declaration(selection)
  assert.ok(wire === 'wireKey' && ts.isConditionalExpression(value))
  const test = value.condition
  assert.ok(ts.isBinaryExpression(test) && name(test.right) === 'key')
  const operator = test.operatorToken.getText()
  assert.ok(operator === '===' || operator === '!==')
  const lookup = test.left
  assert.ok(ts.isPropertyAccessExpression(lookup) && lookup.questionDotToken && name(lookup.name) === 'key')
  assert.equal(name(call(lookup.expression, 'owners', 'get', 1)[0]), 'label')
  function alternative(expr) {
    if (ts.isIdentifier(expr) && expr.text === 'label') return 'false'
    assert.equal(name(call(expr, null, 'encodeURIComponent', 1)[0]), 'key')
    return 'true'
  }
  const encoded = (key, owner) => `(ite (${operator === '===' ? '=' : 'distinct'} ${owner} ${key})
    ${alternative(value.whenTrue)} ${alternative(value.whenFalse)})`

  assert.ok(ts.isIfStatement(branch) && !branch.elseStatement && ts.isBlock(branch.thenStatement))
  assert.equal(branch.thenStatement.statements.length, 2)
  const [create, annotate] = branch.thenStatement.statements
  const [object, initial] = assignment(create, '??=')
  assert.equal(name(object), 'modelRunIdentities')
  assert.ok(ts.isObjectLiteralExpression(initial) && initial.properties.length === 0)
  const fields = storeAt(annotate, 'modelRunIdentities')
  assert.ok(ts.isObjectLiteralExpression(fields))
  assert.deepEqual(fields.properties.map(shorthand).sort(), ['model', 'provider'])
  const [rows, scope] = call(storeAt(write, 'modelRuns'), null, 'computeTransitions', 2)
  assert.ok(ts.isStringLiteral(scope) && scope.text === 'location')
  assert.equal(name(call(rows, null, 'oneAnswerPerRunAndLocation', 1)[0]), group)

  return [{
    name: 'modelKey.ownerGetsLabel',
    variables: { key: 'Int', owner: 'Int' },
    actual: encoded('key', 'owner'),
    expected: '(distinct key owner)',
  }, {
    name: 'modelKey.noOverwrite',
    variables: { sameLabel: 'Bool', a: 'Int', b: 'Int', ownerA: 'Int', ownerB: 'Int' },
    actual: `(let ((altA ${encoded('a', 'ownerA')}) (altB ${encoded('b', 'ownerB')}))
      (=> (and (distinct a b) (=> sameLabel (= ownerA ownerB)))
          (not (ite altA (and altB (= a b)) (and (not altB) sameLabel)))))`,
    expected: 'true',
  }, {
    name: 'modelKey.identityForAmbiguousLabels',
    variables: { encoded: 'Bool', provider: 'String', model: 'String', missing: 'Bool' },
    actual: metadata(branch.expression),
    expected: `(not (and (not encoded) (not (str.contains provider ":"))
                    (or missing (and (not (str.contains model ":")) (distinct model "unknown")))))`,
  }]
}

function wireClaims(site) {
  let handler = site
  while (handler && !ts.isArrowFunction(handler)) handler = handler.parent
  const [build, reply] = handler.body.statements.slice(-2)
  const [result, initResult] = declaration(build)
  assert.ok(ts.isReturnStatement(reply))
  assert.equal(name(call(reply.expression, name(handler.parameters[1].name), 'send', 1)[0]), result)
  const [callback] = call(initResult, 'projectQueries', 'map', 1)
  assert.ok(ts.isArrowFunction(callback) && !callback.modifiers?.length && ts.isBlock(callback.body))
  assert.equal(callback.parameters.length, 1)
  const current = name(callback.parameters[0].name)
  const [init, ids, map, guard, output] = callback.body.statements.slice(-5)
  const [nameOfRuns, start] = declaration(init)
  assert.ok(nameOfRuns === 'modelRuns' && ts.isObjectLiteralExpression(start) && start.properties.length === 0)
  assert.ok(ts.isVariableStatement(ids) && (ids.declarationList.flags & ts.NodeFlags.Let))
  assert.equal(ids.declarationList.declarations.length, 1)
  const [identity] = ids.declarationList.declarations
  assert.ok(name(identity.name) === 'modelRunIdentities' && !identity.initializer)
  const [byModel, rows] = declaration(map)
  assert.equal(byModel, 'byModel')
  const [query] = call(rows, 'rawByQueryModel', 'get', 1)
  member(query, current, 'id')
  assert.ok(ts.isIfStatement(guard) && name(guard.expression) === byModel && !guard.elseStatement && ts.isBlock(guard.thenStatement))
  assert.equal(guard.thenStatement.statements.length, 3)
  const [initOwners, elect, write] = guard.thenStatement.statements
  const [owners, empty] = declaration(initOwners)
  assert.ok(owners === 'owners' && ts.isNewExpression(empty) && name(empty.expression) === 'Map' && empty.arguments?.length === 0)
  assert.ok(ts.isReturnStatement(output) && ts.isObjectLiteralExpression(output.expression))
  const props = output.expression.properties
  assert.equal(props.length, 5)
  const [text, runs, providers, models, spread] = props
  assert.ok(ts.isPropertyAssignment(text) && name(text.name) === 'query')
  member(text.initializer, current, 'query')
  assert.ok(ts.isPropertyAssignment(runs) && name(runs.name) === 'runs' && name(runs.initializer) === 'runEntries')
  assert.equal(shorthand(providers), 'providerRuns')
  assert.equal(shorthand(models), nameOfRuns)
  assert.ok(ts.isSpreadAssignment(spread))
  const condition = ungroup(spread.expression)
  assert.ok(ts.isBinaryExpression(condition) && condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  assert.equal(name(condition.left), 'modelRunIdentities')
  assert.ok(ts.isObjectLiteralExpression(condition.right))
  assert.deepEqual(condition.right.properties.map(shorthand), ['modelRunIdentities'])
  return [...ownerClaims(elect), ...writeClaims(write)]
}
