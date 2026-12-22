// Presentation policy over a single immutable browser configuration. All flags
// vary independently, including omission. Server enforcement and React are separate.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { DEFAULT_VIEWER_RESEARCH_DAILY_RUN_LIMIT } from '../../packages/contracts/src/research.ts'
import { RunKinds } from '../../packages/contracts/src/run.ts'
import { proofSources } from './sources.mjs'
import { fp } from './float.mjs'

const browser = '(and browser configured)'
const dashboard = `(and ${browser} dashboard)`
const demo = `(and ${browser} demo demoEnabled readOnly sampleData)`
const embedded = `(and ${browser} embed embedEnabled)`
const managed = `(and ${dashboard} hasManagedInstance managedInstance)`
const viewers = `(and ${browser} agent hasAgentGrant agentGrant)`
const research = `(and ${browser} research hasResearchGrant researchGrant)`
const optedOut = key => `(and ${dashboard} has${key} (not flag${key}))`
const visible = key => `(not ${optedOut(key)})`
const sweep = '"answer-visibility"'
const legacy = '(and (not hasList) hasLegacySweep legacySweep)'
const managedKind = kind => `(and ${dashboard} (or (and hasList (ite (= ${kind} ${sweep}) listsSweep listsOther)) (and ${legacy} (= ${kind} ${sweep}))))`
const onboarding = key => `(and ${browser} (or (and dashboard hasMode (= mode "${key}")) (and (not (and dashboard hasMode)) hasFlat (= flat "${key}"))))`
const validLimit = `(and (fp.geq limit ${fp(1)}) (not (fp.isInfinite limit)) (fp.eq limit (fp.roundToIntegral RNE limit)))`
const acceptedTab = '(or (not hasTabs) (ite (= tab "overview") hasOverview hasOtherTab))'

const contracts = {
  isPublicDemo: demo,
  isAeroPreview: demo,
  isEmbed: embedded,
  getEmbedConfig: embedded,
  shouldShowDashboardResourceLinks: visible('ResourceLinks'),
  shouldShowDashboardFeedback: visible('Feedback'),
  shouldShowDashboardLocalAgentSetup: visible('LocalAgentSetup'),
  shouldShowDashboardAgentBar: visible('AgentBar'),
  shouldShowDashboardUpdateNotification: visible('UpdateNotification'),
  isManagedDashboard: managed,
  shouldShowDashboardCommunityLinks: `(not (or ${demo} ${managed} ${optedOut('ResourceLinks')}))`,
  dashboardShowsIconMark: `(and ${dashboard} hasBrand (= brand "icon"))`,
  dashboardShowsWhatsNewOnly: `(or ${managed} (and ${dashboard} hasHighlights highlights))`,
  isAeroOpenToViewers: viewers,
  aeroAllowedFor: `(or administrator (and signedIn (= role "viewer") ${viewers}))`,
  isDashboardManagedRunKind: managedKind('requested'),
  isDashboardManagedSweeps: `(and ${dashboard} (or (and hasList listsSweep) ${legacy}))`,
  getOnboardingMode: `(ite (or (not browser) ${onboarding('legacy')}) "legacy" (ite ${onboarding('platform')} "platform" "auto"))`,
  getViewerResearchConfig: research,
  viewerRoleLabel: `(ite ${research} "Analyst" "View only")`,
}

const embedContracts = {
  isEmbedProjectTabAllowed: acceptedTab,
  resolveEmbedProjectTab: `(ite ${acceptedTab} tab (ite (or hasOverview (not nonempty)) "overview" firstTab))`,
  embedQueryLimit: `(and hasEmbed hasQueries hasLimit numeric ${validLimit})`,
}

export const dashboardModeRules = [
  ...Object.keys(contracts).map(name => ({ file: 'apps/web/src/api.ts', name })),
  ...Object.keys(embedContracts).map(name => ({ file: 'apps/web/src/embed.ts', name })),
]

const scalar = (type, value, present = 'true', nil = 'false') => ({ type, value, present, nil })
const bool = value => scalar('Bool', value)
const str = value => scalar('String', value)
const obj = (value, present) => scalar('object', value, present)
const missing = scalar(null, null, 'false')
const nil = scalar(null, null, 'false', 'true')
const ite = (c, x, y) => x === y ? x : `(ite ${c} ${x} ${y})`
const and = (x, y) => x === 'true' ? y : y === 'true' ? x : `(and ${x} ${y})`

function inputs() {
  const variables = {}
  function variable(key, type = 'Bool') {
    assert.ok(!Object.hasOwn(variables, key))
    variables[key] = type
    return key
  }
  const optional = (key, has, type = 'Bool') => scalar(type, variable(key, type), variable(has))
  const flag = key => optional('flag' + key, 'has' + key)
  const config = obj({
    dashboard: obj({
      showResourceLinks: flag('ResourceLinks'),
      showFeedback: flag('Feedback'),
      showLocalAgentSetup: flag('LocalAgentSetup'),
      showAgentBar: flag('AgentBar'),
      showUpdateNotification: flag('UpdateNotification'),
      managedInstance: optional('managedInstance', 'hasManagedInstance'),
      whatsNewOnly: optional('highlights', 'hasHighlights'),
      managedSweeps: optional('legacySweep', 'hasLegacySweep'),
      managedRunKinds: scalar('list', 'kinds', variable('hasList')),
      brandMark: optional('brand', 'hasBrand', 'String'),
      onboardingMode: optional('mode', 'hasMode', 'String'),
    }, variable('dashboard')),
    demo: obj({ enabled: bool(variable('demoEnabled')), readOnly: bool(variable('readOnly')), sampleData: bool(variable('sampleData')) }, variable('demo')),
    embed: obj({ enabled: bool(variable('embedEnabled')) }, variable('embed')),
    agent: obj({ allowViewers: optional('agentGrant', 'hasAgentGrant') }, variable('agent')),
    research: obj({
      allowViewers: optional('researchGrant', 'hasResearchGrant'),
      viewerDailyRunLimit: optional('limit', 'hasLimit', 'Float64'),
    }, variable('research')),
    onboardingMode: optional('flat', 'hasFlat', 'String'),
  }, variable('configured'))
  const window = obj({ __CANONRY_CONFIG__: config }, variable('browser'))
  const account = scalar('object', { role: str(variable('role', 'String')) }, variable('signedIn'), '(not signedIn)')
  const tab = str(variable('tab', 'String'))
  const tabs = scalar('list', 'tabs', variable('hasTabs'))
  // Number.isInteger and typeof distinguish numbers from every other value.
  // Reject coercing operations unless their path has established a number.
  const raw = { ...scalar('Float64', 'limit', 'hasLimit'), numeric: variable('numeric') }
  const grant = obj({ queries: obj({ limit: raw }, variable('hasQueries')) }, variable('hasEmbed'))
  grant.nil = `(and (not hasEmbed) ${variable('nullEmbed')})`
  const args = {
    aeroAllowedFor: [obj({ isAdmin: bool(variable('administrator')), account })],
    isDashboardManagedRunKind: [str(variable('requested', 'String'))],
    isEmbedProjectTabAllowed: [tab, tabs],
    resolveEmbedProjectTab: [tab, tabs],
    embedQueryLimit: [grant],
  }
  variable('hasOverview')
  variable('hasOtherTab')
  variable('nonempty')
  variable('firstTab', 'String')
  variable('listsOther')
  variable('listsSweep')
  return { variables, window, args }
}

// An optional property has a presence bit independent of the value. Guard
// every unprotected dereference on the path where JS would evaluate it.
function compile(tree, name) {
  const policy = Object.hasOwn(contracts, name) ? contracts : embedContracts
  const { variables, window, args } = inputs()
  const safety = []
  function truth(x) {
    if (x.type === 'object' || x.type === 'list') return x.present
    assert.equal(x.type, 'Bool')
    return and(x.present, x.value)
  }
  function select(c, a, b) {
    assert.ok(!a.numeric || !b.type)
    assert.ok(!b.numeric || !a.type)
    if (a.type && b.type) assert.equal(a.type, b.type)
    const type = a.type ?? b.type
    if (type === 'object' || type === 'list') assert.ok(!a.type || !b.type || a.value === b.value)
    const value = a.type && b.type ? ite(c, a.value, b.value) : a.value ?? b.value
    return { ...scalar(type, value, ite(c, a.present, b.present), ite(c, a.nil, b.nil)), numeric: a.numeric ?? b.numeric }
  }
  function equal(a, b) {
    if (!a.type || !b.type) return `(and (= ${a.present} ${b.present}) (= ${a.nil} ${b.nil}))`
    assert.ok(['Bool', 'String'].includes(a.type) && a.type === b.type)
    return `(and (= ${a.present} ${b.present}) (= ${a.nil} ${b.nil}) (=> ${a.present} (= ${a.value} ${b.value})))`
  }
  function imported(key) {
    const imports = tree.statements.filter(ts.isImportDeclaration).flatMap(s =>
      [...(s.importClause?.namedBindings?.elements ?? [])].filter(item => item.name.text === key
        && !item.propertyName && !item.isTypeOnly && !s.importClause.isTypeOnly && s.moduleSpecifier.text === '@canonry/canonry-contracts'))
    assert.equal(imports.length, 1, key)
  }

  function invoke(id, params, path, stack) {
    assert.ok(Object.hasOwn(policy, id) && !stack.includes(id), id)
    const matches = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === id)
    assert.equal(matches.length, 1, id)
    const [fn] = matches
    assert.ok(fn.body && !fn.asteriskToken && !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
    assert.equal(fn.parameters.length, params.length)
    const env = new Map([['undefined', missing], ['window', window]])
    function bind(key, value) {
      assert.ok(ts.isIdentifier(key) && value && !env.has(key.text) && !Object.hasOwn(policy, key.text))
      assert.ok(!['Number', 'RunKinds', 'DEFAULT_VIEWER_RESEARCH_DAILY_RUN_LIMIT'].includes(key.text))
      env.set(key.text, value)
    }
    fn.parameters.forEach((param, i) => {
      assert.ok(!param.initializer && !param.dotDotDotToken)
      if (ts.isIdentifier(param.name)) return bind(param.name, params[i])
      assert.ok(ts.isObjectBindingPattern(param.name) && params[i].type === 'object')
      for (const part of param.name.elements) {
        assert.ok(!part.propertyName && !part.initializer && !part.dotDotDotToken)
        bind(part.name, params[i].value[part.name.text])
      }
    })
    function branch(c, yes, no) {
      const outer = path
      path = and(outer, c)
      const a = yes()
      path = and(outer, `(not ${c})`)
      const b = no()
      path = outer
      return select(c, a, b)
    }
    function check(c) {
      safety.push(`(=> ${path} ${c})`)
    }
    function expr(n) {
      if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n)) return expr(n.expression)
      if (ts.isIdentifier(n) && env.has(n.text)) {
        if (n.text === 'window') check('browser')
        return env.get(n.text)
      }
      if (n.kind === ts.SyntaxKind.TrueKeyword) return bool('true')
      if (n.kind === ts.SyntaxKind.FalseKeyword) return bool('false')
      if (n.kind === ts.SyntaxKind.NullKeyword) return nil
      if (ts.isStringLiteral(n)) {
        assert.match(n.text, /^[a-z -]+$/i)
        return str(JSON.stringify(n.text))
      }
      if (ts.isNumericLiteral(n)) return scalar('Float64', fp(Number(n.text)))
      if (ts.isTypeOfExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'window') {
        return str('(ite browser "object" "undefined")')
      }
      if (ts.isIdentifier(n) && n.text === 'DEFAULT_VIEWER_RESEARCH_DAILY_RUN_LIMIT') {
        imported(n.text)
        return scalar('Float64', fp(DEFAULT_VIEWER_RESEARCH_DAILY_RUN_LIMIT))
      }
      if (ts.isElementAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'RunKinds' && ts.isStringLiteral(n.argumentExpression)) {
        imported('RunKinds')
        const value = RunKinds[n.argumentExpression.text]
        assert.ok(typeof value === 'string' && /^[a-z-]+$/.test(value))
        return str(JSON.stringify(value))
      }
      if (ts.isElementAccessExpression(n) && ts.isNumericLiteral(n.argumentExpression) && n.argumentExpression.text === '0') {
        const list = expr(n.expression)
        assert.ok(list.type === 'list' && list.value === 'tabs')
        check(list.present)
        return scalar('String', 'firstTab', 'nonempty')
      }
      if (ts.isPropertyAccessExpression(n)) {
        const base = expr(n.expression)
        assert.ok(base.type === 'object' && Object.hasOwn(base.value, n.name.text))
        if (!n.questionDotToken) check(base.present)
        const child = base.value[n.name.text]
        return { ...child, present: and(base.present, child.present), nil: child.nil === 'false' ? 'false' : and(base.present, child.nil) }
      }
      if (ts.isObjectLiteralExpression(n)) {
        const fields = {}
        for (const p of n.properties) {
          assert.ok(ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && !Object.hasOwn(fields, p.name.text))
          fields[p.name.text] = expr(p.initializer)
        }
        return obj(fields)
      }
      if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) return bool(`(not ${truth(expr(n.operand))})`)
      if (ts.isConditionalExpression(n)) return branch(truth(expr(n.condition)), () => expr(n.whenTrue), () => expr(n.whenFalse))
      if (ts.isBinaryExpression(n)) {
        const op = n.operatorToken.getText(tree)
        if (ts.isTypeOfExpression(n.left) && op === '===' && ts.isStringLiteral(n.right) && n.right.text === 'number') {
          const raw = expr(n.left.expression)
          assert.ok(raw.numeric)
          return bool(and(raw.present, raw.numeric))
        }
        const a = expr(n.left)
        if (op === '&&') return branch(truth(a), () => expr(n.right), () => a)
        if (op === '||') return branch(truth(a), () => a, () => expr(n.right))
        if (op === '??') return branch(a.present, () => a, () => expr(n.right))
        const b = expr(n.right)
        if (op === '===') return bool(equal(a, b))
        if (op === '!==') return bool(`(not ${equal(a, b)})`)
        if (op === '>' && a.type === 'Float64' && b.type === 'Float64') {
          if (a.numeric) check(a.numeric)
          if (b.numeric) check(b.numeric)
          return bool(`(and ${a.present} ${b.present} (fp.gt ${a.value} ${b.value}))`)
        }
      }
      if (ts.isCallExpression(n) && !n.questionDotToken) {
        const callee = n.expression
        if (ts.isIdentifier(callee)) return invoke(callee.text, n.arguments.map(expr), path, [...stack, id])
        assert.ok(ts.isPropertyAccessExpression(callee) && !callee.questionDotToken && n.arguments.length === 1)
        const arg = expr(n.arguments[0])
        if (callee.name.text === 'isInteger' && ts.isIdentifier(callee.expression) && callee.expression.text === 'Number') {
          assert.equal(arg.type, 'Float64')
          return bool(`(and ${arg.present} ${arg.numeric ?? 'true'} (not (fp.isInfinite ${arg.value})) (fp.eq ${arg.value} (fp.roundToIntegral RTZ ${arg.value})))`)
        }
        if (callee.name.text === 'includes') {
          const list = expr(callee.expression)
          assert.ok(list.type === 'list' && arg.type === 'String')
          check(and(list.present, arg.present))
          if (list.value === 'tabs') {
            assert.ok(['tab', '"overview"'].includes(arg.value))
            return bool(`(ite (= ${arg.value} "overview") hasOverview hasOtherTab)`)
          }
          assert.ok(list.value === 'kinds' && ['requested', sweep].includes(arg.value))
          // Any one requested kind and the sweep probe can vary independently
          // in a list, except when they refer to the same kind.
          return bool(`(ite (= ${arg.value} ${sweep}) listsSweep listsOther)`)
        }
      }
      throw new Error('Unsupported dashboard expression ' + n.getText(tree))
    }
    const body = fn.body.statements
    function run(i) {
      const stmt = body[i]
      assert.ok(stmt, id)
      if (ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isReturnStatement(stmt.thenStatement)) {
        return branch(truth(expr(stmt.expression)), () => expr(stmt.thenStatement.expression), () => run(i + 1))
      }
      if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Const)) {
        for (const decl of stmt.declarationList.declarations) bind(decl.name, expr(decl.initializer))
        return run(i + 1)
      }
      assert.ok(ts.isReturnStatement(stmt) && i === body.length - 1, id)
      return expr(stmt.expression)
    }
    return run(0)
  }
  const result = invoke(name, args[name] ?? [], 'true', [])
  let actual = result.value
  if (name === 'embedQueryLimit') {
    assert.equal(result.type, 'Float64')
    safety.push(`(not ${result.nil})`, `(=> ${result.present} (and ${result.numeric ?? 'true'} (fp.eq ${result.value} limit)))`)
    actual = result.present
  } else if (result.type === 'object') {
    actual = result.present
    safety.push(`(= ${result.nil} (not ${actual}))`)
    if (name === 'getEmbedConfig') assert.equal(result.value, window.value.__CANONRY_CONFIG__.value.embed.value)
    else {
      assert.equal(name, 'getViewerResearchConfig')
      const { allowViewers, viewerDailyRunLimit: count } = result.value
      assert.deepEqual(Object.keys(result.value).sort(), ['allowViewers', 'viewerDailyRunLimit'])
      assert.equal(count.type, 'Float64')
      assert.equal(allowViewers.type, 'Bool')
      const usable = `(and hasLimit ${validLimit})`
      safety.push(`(=> ${actual} (and ${truth(allowViewers)} ${count.present} (fp.eq ${count.value} (ite ${usable} limit ${fp(20)}))))`)
    }
  } else {
    assert.ok(!['getEmbedConfig', 'getViewerResearchConfig'].includes(name))
    safety.push(result.present)
  }
  return { name: 'dashboard mode ' + name, variables, actual: `(and ${safety.join(' ')} (= ${actual} ${policy[name]}))`, expected: 'true' }
}

export function dashboardModeClaims() {
  return Array.from(proofSources(dashboardModeRules), ({ tree, rule }) => compile(tree, rule.name))
}
