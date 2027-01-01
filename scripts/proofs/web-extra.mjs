// Dashboard URL state, query projections and the scope picker. The observed
// operations on values are strict equality, truthiness and copying. Distinct
// literals get distinct atoms. Arbitrary other values (including object
// identities) need only preserve these observations. The raw slot 0 denotes
// a missing own property, distinct from 1 for explicit undefined. Assume
// ordinary plain records, enumerable data properties and standard arrays.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { name } from './syntax.mjs'

const group = (file, ...names) => names.map(name => ({ file: 'apps/web/src/' + file, name }))
export const webExtraRules = [
  ...group('lib/project-scope.ts', 'projectScopeSlot', 'isMeasurementScoped', 'canUseResearchWorkspace', 'unavailableTrackingScope', 'selectedScopeOption'),
  ...group('lib/measurement-view-url.ts', 'patchVisibilitySelection', 'carryVisibilitySearch', 'visibilityReportFirstPageQuery'),
  ...group('queries/sentiment.ts', 'sentimentSelectionFromVisibility'),
]

const missing = '0'
const undef = '1'
const atoms = new Map([[null, '2'], [false, '3'], ['', '4'], [true, '5'], [0, '(- 1)'], [NaN, '(- 2)']])
function atom(value) {
  if (!atoms.has(value)) atoms.set(value, String(atoms.size))
  return atoms.get(value)
}
const map = fields => new Map(Object.entries(fields))
const and = (...xs) => '(and ' + xs.join(' ') + ')'
const or = (...xs) => '(or ' + xs.join(' ') + ')'
const not = x => '(not ' + x + ')'
function scalar(x) {
  assert.equal(typeof x, 'string')
  return x
}
const eq = (x, y) => '(= ' + scalar(x) + ' ' + scalar(y) + ')'
const present = x => not(eq(x, missing))
const truth = x => '(> ' + scalar(x) + ' 4)'
const same = (x, y) => and(eq(x, y), not(eq(x, atom(NaN))))
const oneOf = (x, names) => or(...names.map(key => eq(x, atom(key))))
const choose = (c, x, y) => x === y ? x : '(ite ' + c + ' ' + scalar(x) + ' ' + scalar(y) + ')'
const bool = c => choose(c, atom(true), atom(false))
const read = v => typeof v === 'string' ? choose(present(v), v, undef) : v
function slot(obj, key) {
  assert.ok(obj instanceof Map && obj.has(key), key)
  return obj.get(key)
}
function merge(c, a, b) {
  if (a instanceof Map) {
    assert.ok(b instanceof Map && b.size === a.size)
    return new Map([...a].map(([k, v]) => [k, merge(c, v, slot(b, k))]))
  }
  if (a?.membership) {
    assert.ok(b.membership)
    return { membership: choose(c, a.membership, b.membership) }
  }
  return choose(c, a, b)
}

// Pointwise equivalence for every element suffices for Array.some and
// Array.find on any dense list, including duplicates. The selected list's
// membership bit or the first matching option's identity is then arbitrary.
function lower(fn, args, checks, iteration) {
  const env = new Map([['undefined', undef]])
  const locals = new Set()
  function bind(id, value) {
    assert.ok(!env.has(id), id)
    env.set(id, value)
  }
  function parameter(p) {
    assert.ok(!p.initializer && !p.dotDotDotToken)
    return name(p.name)
  }
  assert.ok(fn.body && !fn.asteriskToken && !fn.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword))
  assert.equal(fn.parameters.length, args.length)
  fn.parameters.forEach((p, i) => bind(parameter(p), args[i]))
  function expr(n) {
    if (ts.isParenthesizedExpression(n)) return expr(n.expression)
    if (ts.isIdentifier(n)) return slot(env, n.text)
    if (ts.isStringLiteral(n)) return atom(n.text)
    if (ts.isNumericLiteral(n)) return atom(Number(n.text))
    if (n.kind === ts.SyntaxKind.NullKeyword) return atom(null)
    if (n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword) return atom(n.kind === ts.SyntaxKind.TrueKeyword)
    if (ts.isPropertyAccessExpression(n) && !n.questionDotToken) return read(slot(expr(n.expression), name(n.name)))
    if (ts.isObjectLiteralExpression(n)) {
      const out = new Map()
      for (const p of n.properties) {
        if (ts.isSpreadAssignment(p)) {
          const source = expr(p.expression)
          assert.ok(source instanceof Map)
          for (const [k, v] of source) out.set(k, choose(present(v), v, out.get(k) ?? missing))
        } else {
          assert.ok(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer))
          const key = name(p.name)
          assert.notEqual(key, '__proto__')
          out.set(key, scalar(expr(p.initializer ?? p.name)))
        }
      }
      return out
    }
    if (ts.isConditionalExpression(n)) return merge(truth(expr(n.condition)), expr(n.whenTrue), expr(n.whenFalse))
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) return bool(not(truth(expr(n.operand))))
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.getText()
      if (op === 'in') {
        const key = expr(n.left)
        const obj = expr(n.right)
        // Only literal keys (also bound by a literal-array callback).
        // An unmodeled key could address the unobserved remainder.
        const field = searchKeys.find(k => k !== '*' && atom(k) === key)
        assert.ok(field && !(field in Object.prototype))
        return bool(present(slot(obj, field)))
      }
      const a = expr(n.left)
      const b = expr(n.right)
      if (op === '&&') return choose(truth(a), b, a)
      if (op === '||') return choose(truth(a), a, b)
      if (op === '===') return bool(same(a, b))
      if (op === '!==') return bool(not(same(a, b)))
    }
    if (ts.isCallExpression(n) && !n.questionDotToken && ts.isPropertyAccessExpression(n.expression) && !n.expression.questionDotToken) {
      const callee = n.expression
      const [callback] = n.arguments
      assert.ok(n.arguments.length === 1 && ts.isArrowFunction(callback) && !callback.modifiers?.length && callback.parameters.length === 1)
      const param = parameter(callback.parameters[0])
      function predicate(value) {
        bind(param, value)
        const result = truth(expr(callback.body))
        env.delete(param)
        return result
      }
      if (ts.isArrayLiteralExpression(callee.expression)) {
        assert.equal(name(callee.name), 'some')
        assert.ok(callee.expression.elements.length)
        return bool(or(...callee.expression.elements.map(e => {
          assert.ok(ts.isStringLiteral(e))
          return predicate(expr(e))
        })))
      }
      const list = expr(callee.expression)
      assert.equal(name(callee.name), iteration.method)
      checks.push(eq(predicate(iteration.element), iteration.matches))
      if (iteration.method === 'some') return scalar(list.membership)
      assert.equal(list, iteration.options)
      return iteration.first
    }
    throw new Error('Unsupported scope expression ' + n.getText())
  }

  // Only the fresh object built by a literal may be updated. Conditional
  // writes leave the previous value (including absence) on every other path.
  function write(n, path) {
    if (ts.isBlock(n)) return n.statements.forEach(stmt => write(stmt, path))
    if (ts.isIfStatement(n)) {
      const test = truth(expr(n.expression))
      write(n.thenStatement, and(path, test))
      if (n.elseStatement) write(n.elseStatement, and(path, not(test)))
      return
    }
    assert.ok(ts.isExpressionStatement(n) && ts.isBinaryExpression(n.expression))
    const { left, operatorToken, right } = n.expression
    assert.ok(operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(left) && !left.questionDotToken)
    const obj = expr(left.expression)
    assert.ok(locals.has(obj))
    const key = name(left.name)
    obj.set(key, choose(path, expr(right), slot(obj, key)))
  }
  function block([stmt, ...rest]) {
    assert.ok(stmt)
    if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Const)) {
      for (const decl of stmt.declarationList.declarations) {
        const value = expr(decl.initializer)
        if (ts.isObjectLiteralExpression(decl.initializer)) locals.add(value)
        if (ts.isObjectBindingPattern(decl.name)) {
          for (const part of decl.name.elements) {
            assert.ok(!part.initializer && !part.dotDotDotToken && !part.propertyName)
            const key = name(part.name)
            bind(key, read(slot(value, key)))
          }
        } else bind(name(decl.name), value)
      }
      return block(rest)
    }
    if (ts.isIfStatement(stmt) && ts.isReturnStatement(stmt.thenStatement) && !stmt.elseStatement) {
      assert.equal(locals.size, 0)
      return merge(truth(expr(stmt.expression)), expr(stmt.thenStatement.expression), block(rest))
    }
    if (ts.isIfStatement(stmt) || ts.isExpressionStatement(stmt)) {
      write(stmt, 'true')
      return block(rest)
    }
    assert.equal(rest.length, 0)
    if (ts.isBlock(stmt)) {
      const outer = new Set(env.keys())
      const result = block(stmt.statements)
      for (const key of env.keys()) if (!outer.has(key)) env.delete(key)
      return result
    }
    if (ts.isSwitchStatement(stmt)) {
      assert.equal(locals.size, 0)
      const key = expr(stmt.expression)
      const cases = []
      let pending = []
      for (const clause of stmt.caseBlock.clauses) {
        if (ts.isDefaultClause(clause)) {
          assert.equal(clause, stmt.caseBlock.clauses.at(-1))
          continue // Proven unreachable below, even for newly declared tabs.
        }
        assert.ok(ts.isStringLiteral(clause.expression))
        pending.push(same(key, expr(clause.expression)))
        if (!clause.statements.length) continue
        assert.equal(clause.statements.length, 1)
        assert.ok(ts.isBlock(clause.statements[0]) || ts.isReturnStatement(clause.statements[0]))
        cases.push([or(...pending), block(clause.statements)])
        pending = []
      }
      assert.ok(cases.length && !pending.length)
      checks.push(or(...cases.map(([guard]) => guard)))
      return cases.reduceRight((fallback, [guard, value]) => merge(guard, value, fallback), cases.at(-1)[1])
    }
    assert.ok(ts.isReturnStatement(stmt))
    return expr(stmt.expression)
  }
  return block(fn.body.statements)
}

function literalDomain(file, id, field) {
  const values = []
  for (const { tree } of proofSources([{ file: 'apps/web/src/' + file }])) {
    const declaration = tree.statements.find(s => (field ? ts.isInterfaceDeclaration(s) : ts.isTypeAliasDeclaration(s)) && s.name.text === id)
    const type = field ? declaration.members.find(m => ts.isPropertySignatureDeclaration(m) && name(m.name) === field).type : declaration.type
    assert.ok(ts.isUnionTypeNode(type))
    for (const member of type.types) {
      assert.ok(ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal))
      values.push(member.literal.text)
    }
  }
  assert.ok(values.length)
  return values
}

const aggregate = [
  'measurementScope', 'measurementScopeKey', 'measurementMarketKey', 'queryClass', 'measurementProvider',
  'measurementModel', 'measurementLocation', 'measurementFrom', 'measurementTo', 'measurementRevision', 'measurementRunId',
]
const triggers = ['manageQueries', 'onboarding', 'setupProject', 'siteHealthRunId', 'siteScan']
// The last slot represents any unrelated URL field. Only static key accesses
// are admitted. Spreads must preserve that slot without inspecting its value.
const searchKeys = [...aggregate, ...triggers, 'scope', 'class', 'measurementQueryKey', 'measurementAnswer', 'runId', 'queryWorkspace', '*']

function compile(fn) {
  const id = name(fn.name)
  const variables = {}
  const domain = []
  const checks = []
  function variable(key, type = 'Int') {
    assert.ok(!Object.hasOwn(variables, key), key)
    variables[key] = type
    return key
  }
  const flag = key => bool(variable(key, 'Bool'))
  const input = (prefix, keys) => new Map(keys.map((k, i) => [k, variable(prefix + i)]))
  function prove(args, expected, iteration) {
    const actual = lower(fn, args, checks, iteration)
    if (expected instanceof Map) {
      assert.ok(actual instanceof Map && actual.size === expected.size, id)
      for (const [key, value] of expected) checks.push(eq(slot(actual, key), value))
    } else checks.push(eq(actual, expected))
    const invariant = and(...checks)
    return { name: 'dashboard scope ' + id, variables, actual: domain.length ? '(=> ' + and(...domain) + ' ' + invariant + ')' : invariant, expected: 'true' }
  }
  if (id === 'projectScopeSlot') {
    const tab = variable('tab')
    domain.push(oneOf(tab, literalDomain('pages/ProjectPage.tsx', 'ProjectPageTab')))
    const tracking = map({ state: variable('state'), mode: variable('mode'), scopeUnavailable: flag('unavailable') })
    const context = map({ tab, tracking, surface: variable('surface'), embedded: flag('embed'), scoped: flag('scoped'), queryWorkspace: variable('workspace') })
    const published = eq('surface', atom('advanced-overview'))
    const report = and('(not embed)', published, eq(tab, atom('overview')))
    const tracked = and('(not embed)', oneOf(tab, ['queries', 'discovery']), eq('workspace', atom('tracked')), eq('state', atom('ready')), eq('mode', atom('advanced')))
    const wide = and('(not embed)', published, 'scoped', oneOf(tab, ['activity', 'traffic', 'agent-readiness', 'conversions', 'search-console', 'backlinks', 'history', 'local', 'opportunities']))
    const picker = choose('unavailable', atom('scope-unavailable'), atom('tracking-picker'))
    return prove([context], map({ kind: choose(tracked, picker, choose(wide, atom('project-wide'), choose(report, atom('report-picker'), atom('none')))) }))
  }
  if (id === 'canUseResearchWorkspace') {
    const role = variable('role')
    const grant = choose(variable('grant', 'Bool'), atom(Symbol.for('viewer-config')), atom(null))
    return prove([role, grant], bool(or('grant', not(eq(role, atom('viewer'))))))
  }
  if (id === 'patchVisibilitySelection' || id === 'carryVisibilitySearch') {
    const prior = input('prior', searchKeys)
    const next = new Map(prior)
    if (id === 'carryVisibilitySearch') {
      for (const key of triggers) next.set(key, undef)
      return prove([prior], next)
    }
    const patch = input('patch', searchKeys)
    const sets = key => present(slot(patch, key))
    const change = or(...aggregate.map(sets))
    const scope = sets('measurementScope')
    const project = eq(slot(patch, 'measurementScope'), atom('project'))
    // Invalidation precedes application of explicit values, except that
    // switching scope always drops the open query, and project has no key.
    const invalidate = { measurementMarketKey: scope, measurementAnswer: or(change, sets('measurementQueryKey')), measurementQueryKey: change }
    for (const [key, old] of prior) {
      const inherited = Object.hasOwn(invalidate, key) ? choose(invalidate[key], undef, old) : old
      next.set(key, choose(sets(key), patch.get(key), inherited))
    }
    for (const [key, clear] of [['scope', scope], ['class', sets('queryClass')], ['measurementScopeKey', project], ['measurementQueryKey', scope]]) {
      next.set(key, choose(clear, undef, next.get(key)))
    }
    return prove([prior, patch], next)
  }
  const selection = input('selection', ['measurementScope', 'measurementScopeKey', 'marketKey', 'provider', 'model', 'location', 'queryClass', 'from', 'to', 'revision', 'measurementRunId', 'queryKey', 'answer'])
  const value = key => read(slot(selection, key))
  const scope = value('measurementScope')
  const key = value('measurementScopeKey')
  const project = eq(scope, atom('project'))
  if (id === 'isMeasurementScoped') {
    return prove([selection], bool(not(and(project, eq(value('marketKey'), undef)))))
  }
  if (id === 'selectedScopeOption') {
    const options = {}
    const first = variable('first')
    const kind = variable('kind')
    const option = variable('option')
    const matches = and(same(scope, read(kind)), or(project, same(key, read(option))))
    return prove([options, selection], first, { method: 'find', options, first, element: map({ kind, id: option }), matches })
  }
  if (id === 'unavailableTrackingScope') {
    domain.push(oneOf(scope, literalDomain('lib/measurement-view-url.ts', 'VisibilitySelectionState', 'measurementScope')))
    const list = name => ({ membership: flag(name) })
    const workspace = map({ groups: list('groupFound'), markets: list('marketFound'), targets: list('propertyFound') })
    const found = or(...['group', 'market', 'property'].map(kind => and(eq(scope, atom(kind)), kind + 'Found')))
    const available = or(project, and(truth(key), found))
    const stableKey = variable('stableKey')
    return prove([workspace, selection], bool(not(available)), { method: 'some', element: map({ stableKey }), matches: same(key, read(stableKey)) })
  }
  // Neither selection admits answer/query identifiers or paging state.
  // Sentiment accepts only a single class and excludes the report window.
  const shared = {
    scope, scopeKey: key, marketKey: value('marketKey'), provider: value('provider'), model: value('model'),
    location: value('location'), runId: value('measurementRunId'), revision: value('revision'),
  }
  const queryClass = value('queryClass')
  if (id === 'visibilityReportFirstPageQuery') {
    return prove([selection], map({ ...shared, queryClass, from: value('from'), to: value('to'), limit: atom(12) }))
  }
  assert.equal(id, 'sentimentSelectionFromVisibility')
  const mode = variable('mode')
  const evaluationDefinitionId = variable('evaluator')
  const selected = choose(eq(queryClass, atom('non-brand')), queryClass, atom('branded'))
  return prove([selection, mode, evaluationDefinitionId], map({ ...shared, mode, evaluationDefinitionId, queryClass: selected }))
}

export function webExtraClaims() {
  return Array.from(proofSources(webExtraRules), ({ tree, rule }) => {
    const matches = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === rule.name)
    assert.equal(matches.length, 1, rule.name)
    return compile(matches[0])
  })
}
