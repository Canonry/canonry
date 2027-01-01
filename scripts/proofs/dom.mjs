// Check native disabled states including enclosing fieldsets and the shared
// write gate. Selected controls also check their JSX branches within a returned
// tree. Earlier returns, React scheduling, browser events and server decisions
// are separate unless explicitly translated.
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import * as ts from 'typescript/ast'
import { acquireParser } from './sources.mjs'
import { WILDCARD_SCOPE } from '../../packages/contracts/src/scopes.ts'

function only(nodes, description) {
  assert.equal(nodes.length, 1, description)
  return nodes[0]
}

function owner(tree, name) {
  return only(tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === name), name)
}

function imported(tree, name, source) {
  const statement = only(tree.statements.filter(s => ts.isImportDeclaration(s)
    && s.importClause?.namedBindings?.elements?.some(item => item.name.text === name && !item.propertyName)), name)
  assert.equal(resolve(dirname(tree.fileName), statement.moduleSpecifier.text), resolve('apps/web/src/' + source + '.js'))
}

function local(block, name) {
  const definitions = block.statements.filter(s => ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Const))
    .flatMap(s => [...s.declarationList.declarations]).filter(d => d.name.text === name)
  return only(definitions, name).initializer
}

function prop(tag, name) {
  const attrs = tag.attributes.properties.filter(p => p.name?.text === name)
  assert.ok(attrs.length <= 1, name)
  if (!attrs.length) return undefined
  if (!attrs[0].initializer) return true
  assert.ok(ts.isJsxExpression(attrs[0].initializer) && attrs[0].initializer.expression)
  return attrs[0].initializer.expression
}

function field(object, key) {
  assert.ok(ts.isObjectLiteralExpression(object))
  assert.ok(object.properties.every(p => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && ts.isIdentifier(p.name)))
  const item = only(object.properties.filter(p => p.name.text === key), key)
  return ts.isShorthandPropertyAssignment(item) ? item.name : item.initializer
}

function tagsIn(fn, accepts) {
  const tags = []
  function visit(node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && accepts(node)) tags.push(node)
    node.forEachChild(visit)
  }
  visit(fn.body)
  return tags
}

function singleTag(fn, name) {
  const tag = only(tagsIn(fn, node => node.tagName.text === name), name)
  assert.ok(!tag.attributes.properties.some(ts.isJsxSpreadAttribute))
  return tag
}

function checkForwarded(tag, rest) {
  const spread = only(tag.attributes.properties.filter(ts.isJsxSpreadAttribute), 'forwarded button props')
  assert.ok(ts.isIdentifier(spread.expression) && spread.expression.text === rest)
  assert.ok(!prop(tag, 'onClick') && !prop(tag, 'asChild'))
}

// Button chooses a native button by default and forwards the disabled prop.
// WriteButton removes disabled from the spread before applying the account gate.
function writeGate(read) {
  const button = local(read('components/ui/button'), 'Button')
  assert.equal(button.expression.name.text, 'forwardRef')
  assert.equal(button.expression.expression.text, 'React')
  const [render] = button.arguments
  const fields = render.parameters[0].name.elements
  assert.equal(only(fields.filter(f => f.name.text === 'asChild'), 'asChild').initializer.kind, ts.SyntaxKind.FalseKeyword)
  assert.ok(!fields.some(f => ['disabled', 'onClick'].includes((f.propertyName ?? f.name).text)))
  assert.equal(render.body.statements.length, 2)
  assert.ok(ts.isReturnStatement(render.body.statements[1]))
  const comp = local(render.body, 'Comp')
  assert.ok(ts.isIdentifier(comp.condition) && comp.condition.text === 'asChild')
  assert.ok(ts.isStringLiteral(comp.whenFalse) && comp.whenFalse.text === 'button')
  const native = render.body.statements.at(-1).expression
  assert.equal(native.tagName.text, 'Comp')
  assert.equal(prop(native, 'disabled'), undefined)
  checkForwarded(native, only(fields.filter(f => f.dotDotDotToken), 'button rest').name.text)

  const access = read('components/shared/AccessControls')
  imported(access, 'Button', 'components/ui/button')
  imported(access, 'useAccount', 'contexts/account-context')
  const wrapper = owner(access, 'WriteButton')
  const inputs = wrapper.parameters[0].name.elements
  assert.ok(!inputs.some(f => (f.propertyName ?? f.name).text === 'onClick'))
  assert.ok(inputs.some(f => !f.propertyName && f.name.text === 'disabled' && !f.initializer))
  const rest = only(inputs.filter(f => f.dotDotDotToken), 'write rest').name.text
  const [account, branch, fallback] = wrapper.body.statements
  assert.equal(wrapper.body.statements.length, 3)
  const source = account.declarationList.declarations[0]
  assert.ok(ts.isCallExpression(source.initializer) && source.initializer.expression.text === 'useAccount')
  assert.ok(source.name.elements.some(f => !f.propertyName && f.name.text === 'canWrite' && !f.initializer))
  assert.ok(ts.isIfStatement(branch) && !branch.elseStatement && ts.isIdentifier(branch.expression) && branch.expression.text === 'canWrite')
  function returned(stmt) {
    assert.ok(ts.isReturnStatement(stmt))
    const tag = stmt.expression
    assert.equal(tag.tagName.text, 'Button')
    checkForwarded(tag, rest)
    return condition(prop(tag, 'disabled'), {})
  }
  return '(ite canWrite ' + returned(branch.thenStatement) + ' ' + returned(fallback) + ')'
}

// Saves renders its own native button only when no custom `primary` node is passed.
// Verify that default button carries `disabled={disabled || saving}`, `type={primaryType}`
// and `onClick={onSave}` so callers using <Saves> inherit the same DOM proof.
function savesGate(read) {
  const settings = read('components/shared/SettingRows')
  const saves = owner(settings, 'Saves')
  const fields = saves.parameters[0].name.elements
  for (const [name, expectedDefault] of [['primary', undefined], ['onSave', undefined], ['primaryType', 'button'], ['saving', false], ['disabled', false]]) {
    const field = only(fields.filter(f => !f.propertyName && f.name.text === name), 'Saves.' + name)
    if (expectedDefault === undefined) assert.ok(!field.initializer, 'Saves.' + name)
    else if (expectedDefault === false) assert.equal(field.initializer.kind, ts.SyntaxKind.FalseKeyword, 'Saves.' + name)
    else assert.ok(ts.isStringLiteral(field.initializer) && field.initializer.text === expectedDefault, 'Saves.' + name)
  }
  const showDefault = local(saves.body, 'showDefaultPrimary')
  const showDefaultExpr = condition(showDefault, {})
  assert.equal(showDefaultExpr, '(and primary__undefined (or (not onSave__undefined) primaryType__string_submit))')
  const native = only(tagsIn(saves, tag => tag.tagName.text === 'button' && prop(tag, 'onClick')?.text === 'onSave'), 'Saves primary button')
  assert.ok(!native.attributes.properties.some(ts.isJsxSpreadAttribute))
  assert.equal(path(prop(native, 'type')), 'primaryType')
  const disabledExpr = condition(prop(native, 'disabled'), {})
  assert.equal(disabledExpr, '(or disabled saving)')
  assert.equal(rendered(native, { expanded: new Map([['showDefaultPrimary', showDefaultExpr]]) }, saves), '(and ' + showDefaultExpr + ' (not (not primary__undefined)))')
  const trailing = local(saves.body, 'trailing')
  assert.ok(ts.isBinaryExpression(trailing) && trailing.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
    && trailing.left.text === 'extras' && trailing.right.text === 'children', 'Saves.trailing')
  const trailingRefs = localRefs(saves, only(saves.body.statements.flatMap(s => ts.isVariableStatement(s) ? [...s.declarationList.declarations] : []).filter(d => d.name.text === 'trailing'), 'Saves.trailing'))
  assert.ok(!tagsIn(saves, t => t.tagName.text === 'fieldset').length, 'Saves has no fieldset wrapper')
  assert.ok(trailingRefs.some(ref => ts.isJsxExpression(ref.parent) && rendered(ref, {}, saves) === '(and trailing)'), 'Saves renders trailing unconditionally when provided')
  const cancelRender = only(tagsIn(saves, tag => tag.tagName.text === 'div').flatMap(div => div.parent.children.filter(c => ts.isJsxExpression(c) && ts.isConditionalExpression(c.expression) && ts.isIdentifier(c.expression.whenTrue) && c.expression.whenTrue.text === 'cancel')), 'Saves cancel slot')
  const cancelCond = cancelRender.expression.condition
  assert.ok(ts.isBinaryExpression(cancelCond) && cancelCond.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    && ts.isBinaryExpression(cancelCond.left) && cancelCond.left.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
    && cancelCond.left.left.text === 'cancel' && cancelCond.left.right.kind === ts.SyntaxKind.FalseKeyword
    && condition(cancelCond.right, {}) === '(not cancel__undefined)', 'Saves renders custom cancel unconditionally')
  return disabledExpr
}

// The one step an empty page offers stands in its `action` slot. The slot draws
// what it is given and adds no gate of its own, so the control inside keeps the
// availability its caller wrote.
function emptyStateSlot(read) {
  const empty = owner(read('components/shared/EmptyState'), 'EmptyState')
  only(empty.parameters[0].name.elements.filter(field => !field.propertyName && !field.initializer && field.name.text === 'action'), 'EmptyState.action')
  assert.ok(!tagsIn(empty, tag => tag.tagName.text === 'fieldset').length, 'EmptyState has no fieldset wrapper')
  const slots = tagsIn(empty, tag => tag.tagName.text === 'div').flatMap(div => ts.isJsxElement(div.parent)
    ? div.parent.children.filter(child => ts.isJsxExpression(child) && ts.isIdentifier(child.expression) && child.expression.text === 'action')
    : [])
  assert.equal(rendered(only(slots, 'EmptyState action slot').expression, {}, empty), '(and action)', 'EmptyState draws its action whenever it has one')
}

// Follow both gates to the value the dashboard gives React. Membership is a
// single observation about an arbitrary list of scopes. No named write grant
// confers general write access, and awaiting key metadata outranks any session.
function accountClaims(read, claim, gate) {
  const tree = read('contexts/account-context')
  const auth = read('components/auth/AuthGate')
  imported(auth, 'AccountProvider', 'contexts/account-context')
  const provider = singleTag(owner(auth, 'AuthGate'), 'AccountProvider')
  for (const name of ['account', 'apiKey', 'apiKeyPending']) assert.equal(path(prop(provider, name)), name)

  const account = owner(tree, 'AccountProvider')
  for (const name of ['account', 'apiKey', 'apiKeyPending', 'children']) {
    const item = only(account.parameters[0].name.elements.filter(p => p.name.text === name), name)
    assert.ok(!item.propertyName && (name === 'apiKeyPending' ? item.initializer.kind === ts.SyntaxKind.FalseKeyword : !item.initializer))
  }
  const root = only(tagsIn(account, tag => path(tag.tagName) === 'AccountContext_Provider'), 'context provider')
  assert.ok(!root.attributes.properties.some(ts.isJsxSpreadAttribute))
  assert.equal(path(only(root.parent.children, 'provided children').expression), 'children')
  assert.ok(ts.isReturnStatement(root.parent.parent) && account.body.statements.length === 2)
  const hook = only(owner(tree, 'useAccount').body.statements, 'account context')
  assert.ok(ts.isReturnStatement(hook) && ts.isCallExpression(hook.expression) && hook.expression.expression.text === 'useContext')
  assert.equal(path(only(hook.expression.arguments, 'account read')), 'AccountContext')

  const key = owner(tree, 'accountStateForApiKey')
  assert.equal(key.parameters[0].name.text, 'apiKey')
  const statements = [...key.body.statements]
  const result = statements.pop()
  assert.ok(ts.isReturnStatement(result))
  assert.equal(WILDCARD_SCOPE, '*')
  const scopes = only(tree.statements.filter(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === '@canonry/canonry-contracts'), 'scopes')
  assert.ok(scopes.importClause.namedBindings.elements.some(item => item.name.text === 'WILDCARD_SCOPE' && !item.propertyName))
  const aliases = { scope: true, expanded: new Map() }
  for (const stmt of statements) {
    assert.ok(ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Const))
    for (const declaration of stmt.declarationList.declarations) {
      aliases.expanded.set(path(declaration.name), condition(declaration.initializer, aliases))
    }
  }
  function projection(node, name) {
    if (ts.isConditionalExpression(node)) {
      return '(ite ' + condition(node.condition, {}) + ' ' + projection(node.whenTrue, name) + ' ' + projection(node.whenFalse, name) + ')'
    }
    if (ts.isIdentifier(node)) return projection(local(tree, node.text), name)
    if (ts.isCallExpression(node)) {
      assert.ok(!node.questionDotToken && node.expression.text === key.name.text)
      assert.equal(path(only(node.arguments, 'key metadata')), 'apiKey')
      node = result.expression
    }
    const projected = field(node, name)
    if (name === 'account') {
      if (projected.kind === ts.SyntaxKind.NullKeyword) return 'false'
      assert.equal(path(projected), 'account')
      return 'account'
    }
    return condition(projected, node === result.expression ? aliases : {})
  }
  const value = local(account.body, path(prop(root, 'value')))
  const write = projection(value, 'canWrite')
  const admin = projection(value, 'isAdmin')
  const session = '(or (not account) account_role__string_admin)'
  const general = '(and (not apiKeyPending) (ite apiKey (and apiKey_scopes__wildcard (not apiKey_readOnly)) ' + session + '))'
  const instance = '(and (not apiKeyPending) (ite apiKey (and apiKey_scopes__wildcard apiKey_projectId__null) ' + session + '))'
  claim('session and API key write authority', write, general)
  claim('session and API key administrator authority', admin, instance)
  claim('only a signed-in session supplies an account', projection(value, 'account'), '(and account (not (or apiKeyPending apiKey)))')
  claim('effective account write access', '(not ' + gate.replace(/\bcanWrite\b/g, write) + ')', '(and (not disabled) ' + general + ')')

  // Check the early return that yields the protected children and exclude
  // references to them anywhere in the fallback, including nested elements.
  const screen = owner(read('components/shared/AccessControls'), 'AdminOnly')
  const [readAccount, branch, fallback] = screen.body.statements
  assert.equal(screen.body.statements.length, 3)
  const source = only(readAccount.declarationList.declarations, 'screen access')
  assert.ok(ts.isCallExpression(source.initializer) && source.initializer.expression.text === 'useAccount')
  assert.ok(source.name.elements.some(f => !f.propertyName && f.name.text === 'isAdmin' && !f.initializer))
  assert.ok(ts.isIfStatement(branch) && !branch.elseStatement && ts.isReturnStatement(branch.thenStatement) && ts.isReturnStatement(fallback))
  const fragment = branch.thenStatement.expression
  assert.ok(ts.isJsxFragment(fragment))
  assert.equal(path(only(fragment.children, 'protected children').expression), 'children')
  function excludeChildren(node) {
    if (ts.isIdentifier(node)) assert.notEqual(node.text, 'children')
    node.forEachChild(excludeChildren)
  }
  excludeChildren(fallback)
  const access = condition(branch.expression, { expanded: new Map([['isAdmin', admin]]) })
  claim('administrator screen', access, instance)
}

function path(node, aliases = {}) {
  if (ts.isIdentifier(node)) {
    assert.match(node.text, /^[a-z][a-z0-9]*$/i)
    return aliases.paths?.get(node.text) ?? node.text
  }
  if (ts.isPropertyAccessExpression(node)) return path(node.expression, aliases) + (node.questionDotToken ? '__opt__' : '_') + path(node.name)
  if (ts.isCallExpression(node) && !node.questionDotToken && !node.expression.questionDotToken && !node.arguments.length) {
    if (['trim', 'toLowerCase'].includes(node.expression.name?.text)) return path(node.expression.expression, aliases) + '__' + node.expression.name.text
    if (['isEmbed', 'isPublicDemo', 'isDashboardManagedSweeps'].includes(node.expression.text)) return node.expression.text + '__called'
  }
  if (ts.isCallExpression(node) && !node.questionDotToken && node.expression.text === 'hasActiveRun' && node.arguments.length === 1) {
    const [arg] = node.arguments
    if (ts.isElementAccessExpression(arg) && ts.isIdentifier(arg.expression) && arg.expression.text === 'RunKinds' && ts.isStringLiteral(arg.argumentExpression)) {
      return 'hasActiveRun__' + arg.argumentExpression.text.replaceAll('-', '_')
    }
  }
  throw new Error('Unsupported JSX input ' + ts.SyntaxKind[node.kind])
}

// Inline the actual preview and research decisions, including the arguments
// selected by the component. Accept only straight-line guards and a return.
function invoke(call, aliases) {
  assert.ok(!call.questionDotToken)
  const fn = owner(aliases.tree, call.expression.text)
  assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
  assert.equal(call.arguments.length, fn.parameters.length)
  const inputs = new Map()
  fn.parameters.forEach((param, i) => {
    assert.ok(ts.isIdentifier(param.name) && !param.initializer && !param.dotDotDotToken)
    const name = param.name.text
    const arg = call.arguments[i]
    if (ts.isObjectLiteralExpression(arg)) {
      for (const item of arg.properties) {
        assert.ok((ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) && ts.isIdentifier(item.name))
        const key = name + '_' + item.name.text
        assert.ok(!inputs.has(key))
        inputs.set(key, ts.isPropertyAssignment(item) ? item.initializer : item.name)
      }
    } else inputs.set(name, arg)
  })
  const body = [...fn.body.statements]
  const last = body.pop()
  assert.ok(ts.isReturnStatement(last) && last.expression)
  const terms = body.map(stmt => {
    assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isReturnStatement(stmt.thenStatement))
    assert.equal(stmt.thenStatement.expression.kind, ts.SyntaxKind.FalseKeyword)
    return '(not ' + condition(stmt.expression, { inputs, caller: aliases }) + ')'
  })
  return '(and ' + [...terms, condition(last.expression, { inputs, caller: aliases })].join(' ') + ')'
}

function operand(node, aliases) {
  if (!aliases.inputs) return path(node, aliases)
  const input = aliases.inputs.get(path(node))
  assert.ok(input)
  return path(input, aliases.caller)
}

// Boolean atoms stand for independent observations. For example x__trim is
// whether the trimmed string is nonempty and x__null means x === null.
// Taking every valuation includes combinations unreachable in the UI.
function condition(node, aliases) {
  if (node === undefined || node.kind === ts.SyntaxKind.FalseKeyword) return 'false'
  if (node === true || node.kind === ts.SyntaxKind.TrueKeyword) return 'true'
  const emit = n => condition(n, aliases)
  if (ts.isParenthesizedExpression(node)) return emit(node.expression)
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return '(not ' + emit(node.operand) + ')'
  if (ts.isConditionalExpression(node)) return '(ite ' + emit(node.condition) + ' ' + emit(node.whenTrue) + ' ' + emit(node.whenFalse) + ')'
  if (ts.isCallExpression(node) && ['canRunResearch', 'sweepPreviewAllowsStart', 'canConfirmProjectSweep'].includes(node.expression.text)) {
    return invoke(node, aliases)
  }
  if (ts.isCallExpression(node) && !node.questionDotToken && !node.expression.questionDotToken && node.arguments.length === 1) {
    const [arg] = node.arguments
    if (node.expression.name?.text === 'includes' && arg.text === 'WILDCARD_SCOPE' && ts.isIdentifier(arg) && aliases.scope) {
      return path(node.expression.expression) + '__wildcard'
    }
    if (node.expression.name?.text === 'some' && ts.isArrowFunction(arg)) {
      const [param] = arg.parameters
      assert.ok(arg.parameters.length === 1 && ts.isIdentifier(param.name) && !param.initializer && !param.dotDotDotToken && !arg.modifiers?.length)
      const test = arg.body
      assert.ok(ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
      assert.ok(ts.isPropertyAccessExpression(test.left) && !test.left.questionDotToken && ts.isIdentifier(test.left.expression) && test.left.expression.text === param.name.text)
      const string = ts.isStringLiteral(test.right)
      if (string) assert.match(test.right.text, /^[a-z-]+$/)
      else assert.ok(ts.isIdentifier(test.right) && test.right.text !== param.name.text)
      const value = string ? test.right.text.replaceAll('-', '_') : 'equals__' + path(test.right)
      return path(node.expression.expression) + '__some_' + path(test.left.name) + '_' + value
    }
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return '(' + (op === ts.SyntaxKind.BarBarToken ? 'or' : 'and') + ' ' + emit(node.left) + ' ' + emit(node.right) + ')'
    }
    if (op === ts.SyntaxKind.GreaterThanToken && ts.isNumericLiteral(node.right) && node.right.text === '0') return operand(node.left, aliases) + '__positive'
    if (op === ts.SyntaxKind.GreaterThanEqualsToken && ts.isNumericLiteral(node.right) && /^\d+$/.test(node.right.text)) {
      return '(>= ' + operand(node.left, aliases) + '__count ' + node.right.text + ')'
    }
    assert.ok(op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken)
    let suffix
    if (node.right.kind === ts.SyntaxKind.NullKeyword) suffix = 'null'
    else if (node.right.kind === ts.SyntaxKind.TrueKeyword) suffix = 'true'
    else if (ts.isIdentifier(node.right) && node.right.text === 'undefined') suffix = 'undefined'
    else if (ts.isIdentifier(node.right) || ts.isPropertyAccessExpression(node.right)) suffix = 'equals__' + operand(node.right, aliases)
    else if (ts.isNumericLiteral(node.right) && node.right.text === '0') suffix = 'zero'
    else if (ts.isStringLiteral(node.right) && /^[a-z-]+$/.test(node.right.text)) suffix = 'string_' + node.right.text.replaceAll('-', '_')
    else throw new Error('Unsupported JSX comparison')
    const key = operand(node.left, aliases) + '__' + suffix
    return op === ts.SyntaxKind.EqualsEqualsEqualsToken ? key : '(not ' + key + ')'
  }
  if (ts.isCallExpression(node) && node.expression.text === 'Boolean' && node.arguments.length === 1) return emit(node.arguments[0])
  const key = path(node, aliases)
  if (aliases.inputs) {
    assert.ok(aliases.inputs.has(key))
    return condition(aliases.inputs.get(key), aliases.caller)
  }
  return aliases.expanded?.get(key) ?? key
}

function matches(handler, action) {
  if (!handler || handler === true) return false
  if (ts.isIdentifier(handler)) return handler.text === action
  if (ts.isPropertyAccessExpression(handler) && ts.isIdentifier(handler.expression)) {
    return handler.expression.text + '_' + handler.name.text === action
  }
  if (ts.isCallExpression(handler) && handler.expression.text === 'asyncHandler') return matches(handler.arguments[0], action)
  if (!ts.isArrowFunction(handler)) return false
  let call = handler.body
  if (action === 'props_onSubmit' && ts.isBlock(call) && call.statements.length === 1) {
    const [guard] = call.statements
    if (!ts.isIfStatement(guard) || guard.expression.text !== 'canRun' || guard.elseStatement) return false
    const statements = guard.thenStatement.statements
    if (statements.length !== 2 || !ts.isVariableStatement(statements[0])) return false
    call = statements[1].expression
  }
  if (ts.isBlock(call)) {
    const statements = [...call.statements]
    const first = statements[0]?.expression
    if (first && ts.isCallExpression(first) && (first.expression.name?.text === 'preventDefault' || first.expression.text === 'reset')) statements.shift()
    const guard = statements[0]
    if (guard && ts.isIfStatement(guard) && !guard.elseStatement && ts.isReturnStatement(guard.thenStatement) && !guard.thenStatement.expression) statements.shift()
    const binding = statements[0]
    if (
      statements.length === 2
      && binding
      && ts.isVariableStatement(binding)
      && (binding.declarationList.flags & ts.NodeFlags.Const)
      && binding.declarationList.declarations.length === 1
      && ts.isIdentifier(binding.declarationList.declarations[0].name)
      && binding.declarationList.declarations[0].name.text !== action.split('_')[0]
      && ts.isExpressionStatement(statements[1])
    ) statements.shift()
    if (statements.length !== 1 || !ts.isExpressionStatement(statements[0])) return false
    call = statements[0].expression
  }
  if (ts.isVoidExpression(call) || ts.isAwaitExpression(call)) call = call.expression
  if (ts.isCallExpression(call) && call.expression.name?.text === 'then') call = call.expression.expression
  if (ts.isCallExpression(call) && call.expression.name?.text === 'resolve' && call.expression.expression.text === 'Promise' && call.arguments.length === 1) {
    call = call.arguments[0]
  }
  return ts.isCallExpression(call) && matches(call.expression, action)
}

function matchesAction(node, action) {
  if (node.tagName.text === 'Saves') {
    if (!action.startsWith('submit:')) return matches(prop(node, 'onSave'), action)
    const primaryType = node.attributes.properties.find(p => p.name?.text === 'primaryType')?.initializer
    if (!primaryType || !ts.isStringLiteral(primaryType) || primaryType.text !== 'submit') return false
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isJsxElement(parent) && parent.openingElement.tagName.text === 'form') {
        return matches(prop(parent.openingElement, 'onSubmit'), action.slice(7))
      }
    }
    return false
  }
  if (!action.startsWith('submit:')) return matches(prop(node, 'onClick'), action)
  const type = node.attributes.properties.find(p => p.name?.text === 'type')?.initializer
  if (!type || !ts.isStringLiteral(type) || type.text !== 'submit') return false
  assert.ok(!prop(node, 'form') && !prop(node, 'onClick'))
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isJsxElement(parent) && parent.openingElement.tagName.text === 'form') {
      return matches(prop(parent.openingElement, 'onSubmit'), action.slice(7))
    }
  }
  return false
}

function actions(fn, action) {
  if (action.startsWith('input:')) {
    const field = action.slice(6)
    return tagsIn(fn, tag => tag.tagName.text === 'input' && ['value', 'checked'].some(name => {
      const value = prop(tag, name)
      if (!value) return false
      if (ts.isIdentifier(value)) return value.text === field
      return ts.isConditionalExpression(value) && ts.isStringLiteral(value.whenTrue) && value.whenTrue.text === ''
        && ts.isIdentifier(value.whenFalse) && value.whenFalse.text === field
    }))
  }
  return tagsIn(fn, tag => (['Button', 'WriteButton', 'button'].includes(tag.tagName.text) || (tag.tagName.text === 'Saves' && prop(tag, 'primary') === undefined)) && matchesAction(tag, action))
}

// Translate both paths of a ternary, and the RHS of short-circuit JSX.
// Reject controls inside callbacks or other expressions whose execution
// cannot be inferred from the selected return tree.
function rendered(tag, aliases, fn) {
  const guards = []
  for (let child = tag, parent = child.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isReturnStatement(parent)) {
      let owner = parent.parent
      while (owner && !ts.isFunctionLikeDeclaration(owner)) owner = owner.parent
      assert.ok(owner === fn, 'Nested callback in ' + fn.name.text)
      return guards.length ? '(and ' + guards.join(' ') + ')' : 'true'
    }
    if (ts.isConditionalExpression(parent)) {
      assert.ok(child === parent.whenTrue || child === parent.whenFalse)
      const term = condition(parent.condition, aliases)
      guards.push(child === parent.whenTrue ? term : '(not ' + term + ')')
    } else if (ts.isBinaryExpression(parent)) {
      assert.ok(child === parent.right && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
      guards.push(condition(parent.left, aliases))
    } else {
      assert.ok(ts.isJsxElement(parent) || ts.isJsxFragment(parent) || ts.isJsxExpression(parent) || ts.isParenthesizedExpression(parent),
        'Unsupported JSX branch ' + ts.SyntaxKind[parent.kind])
    }
  }
  throw new Error('Missing JSX return')
}

function localRefs(fn, decl) {
  assert.ok(ts.isIdentifier(decl.name))
  const varName = decl.name.text
  assert.equal(decl.parent.declarations.length, 1, 'Multi-declarator JSX binding ' + varName)
  const stmt = decl.parent.parent
  const index = fn.body.statements.indexOf(stmt)
  assert.ok((decl.parent.flags & ts.NodeFlags.Const) && index >= 0, 'Non-const JSX binding ' + varName)
  const refs = []
  function visit(node, beforeDecl) {
    if (ts.isIdentifier(node) && node.text === varName) {
      const p = node.parent
      if (ts.isPropertyAccessExpression(p) && p.name.pos === node.pos) return
      if (ts.isPropertyAssignment(p) && p.name.pos === node.pos) return
      if (ts.isMethodDeclaration(p) && p.name.pos === node.pos) return
      if (ts.isJsxAttribute(p) && p.name.pos === node.pos) return
      if (
        (ts.isJsxOpeningElement(p) || ts.isJsxClosingElement(p) || ts.isJsxSelfClosingElement(p))
        && p.tagName.pos === node.pos && /^[a-z]/.test(varName)
      ) return
      if (
        (ts.isVariableDeclaration(p) || p.kind === ts.SyntaxKind.Parameter || ts.isBindingElement(p) || ts.isFunctionDeclaration(p))
        && p.name?.pos === node.pos
      ) {
        assert.fail('Shadowed JSX binding ' + varName)
      }
      assert.ok(!beforeDecl, 'Hoisted reference to JSX binding ' + varName)
      refs.push(node)
    }
    node.forEachChild(child => visit(child, beforeDecl))
  }
  if (decl.initializer) visit(decl.initializer, true)
  for (let i = 0; i < fn.body.statements.length; i++) {
    if (i === index) continue
    visit(fn.body.statements[i], i < index)
  }
  assert.ok(refs.length > 0, 'Unrendered JSX binding ' + varName)
  return refs
}

function returnGuards(ret, fn, aliases) {
  const guards = []
  for (let child = ret, parent = ret.parent; parent; child = parent, parent = parent.parent) {
    if (parent.pos === fn.body.pos) return guards
    if (ts.isBlock(parent)) continue
    if (ts.isIfStatement(parent)) {
      const term = condition(parent.expression, aliases)
      if (child.pos === parent.thenStatement.pos) {
        guards.push(term)
      } else if (parent.elseStatement && child.pos === parent.elseStatement.pos) {
        guards.push('(not ' + term + ')')
      } else {
        assert.fail('Unsupported if branch in ' + fn.name.text)
      }
      continue
    }
    assert.fail('Unsupported return branch in ' + fn.name.text + ': ' + ts.SyntaxKind[parent.kind])
  }
  assert.fail('Return outside function body in ' + fn.name.text)
}

function lockOf(element, gate, aliases, saves) {
  assert.ok(!element.attributes.properties.some(ts.isJsxSpreadAttribute))
  if (element.tagName.text === 'Saves') {
    const dis = condition(prop(element, 'disabled'), aliases)
    const sav = condition(prop(element, 'saving'), aliases)
    return saves.replace(/\b(disabled|saving)\b/g, token => (token === 'disabled' ? dis : sav))
  }
  const expr = condition(prop(element, 'disabled'), aliases)
  return element.tagName.text === 'WriteButton' ? gate.replace(/\bdisabled\b/g, expr) : expr
}

function availableAt(node, gate, aliases, fn, branches, initialLocks = [], saves) {
  const guards = []
  const locks = [...initialLocks]
  for (let child = node, parent = child.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isJsxElement(parent)) {
      const element = parent.openingElement
      assert.notEqual(element.tagName.text, 'legend', 'fieldset exception needs a separate model')
      if (element.tagName.text === 'fieldset') locks.push(lockOf(element, gate, aliases, saves))
    }
    if (ts.isReturnStatement(parent)) {
      const extra = branches ? returnGuards(parent, fn, aliases) : []
      const allGuards = [...guards, ...extra]
      const enable = '(not (or ' + locks.join(' ') + '))'
      return allGuards.length ? '(and ' + allGuards.join(' ') + ' ' + enable + ')' : enable
    }
    if (ts.isVariableDeclaration(parent)) {
      if (!branches && parent.parent.parent.parent !== fn.body) continue
      const sites = localRefs(fn, parent).map(ref => availableAt(ref, gate, aliases, fn, branches, locks, saves))
      const placed = sites.length === 1 ? sites[0] : '(or ' + sites.join(' ') + ')'
      return guards.length ? '(and ' + guards.join(' ') + ' ' + placed + ')' : placed
    }
    if (branches) {
      if (ts.isConditionalExpression(parent)) {
        assert.ok(child === parent.whenTrue || child === parent.whenFalse)
        const term = condition(parent.condition, aliases)
        guards.push(child === parent.whenTrue ? term : '(not ' + term + ')')
      } else if (ts.isBinaryExpression(parent)) {
        assert.ok(child === parent.right && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
        guards.push(condition(parent.left, aliases))
      } else if (ts.isJsxAttribute(parent) && (parent.name.text === 'extras' || parent.name.text === 'cancel') && parent.parent.parent.tagName?.text === 'Saves') {
        imported(aliases.tree, 'Saves', 'components/shared/SettingRows')
      } else if (ts.isJsxAttribute(parent) && parent.name.text === 'action' && parent.parent.parent.tagName?.text === 'EmptyState') {
        imported(aliases.tree, 'EmptyState', 'components/shared/EmptyState')
      } else if ((ts.isJsxAttributes(parent) || ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent))
        && (ts.isJsxAttributes(parent) ? parent.parent : parent).tagName?.text === 'EmptyState') {
        // verified by emptyStateSlot
      } else if (ts.isJsxAttributes(parent) && parent.parent.tagName?.text === 'Saves') {
        // verified by savesGate
      } else if (ts.isJsxSelfClosingElement(parent) && parent.tagName?.text === 'Saves') {
        // verified by savesGate
      } else {
        assert.ok(ts.isJsxElement(parent) || ts.isJsxFragment(parent) || ts.isJsxExpression(parent) || ts.isParenthesizedExpression(parent),
          'Unsupported JSX branch ' + ts.SyntaxKind[parent.kind])
      }
    }
  }
  if (!branches) return '(not (or ' + locks.join(' ') + '))'
  throw new Error('Missing JSX return')
}

function enabled(tag, gate, aliases, saves) {
  const locks = []
  if (tag.tagName.text === 'WriteButton') imported(aliases.tree, 'WriteButton', 'components/shared/AccessControls')
  if (tag.tagName.text === 'Button') imported(aliases.tree, 'Button', 'components/ui/button')
  if (tag.tagName.text === 'Saves') {
    imported(aliases.tree, 'Saves', 'components/shared/SettingRows')
    assert.equal(prop(tag, 'primary'), undefined)
  }
  assert.equal(prop(tag, 'asChild'), undefined)
  locks.push(lockOf(tag, gate, aliases, saves))
  for (let parent = tag.parent; parent; parent = parent.parent) {
    if (!ts.isJsxElement(parent)) continue
    const element = parent.openingElement
    assert.notEqual(element.tagName.text, 'legend', 'fieldset exception needs a separate model')
    if (element.tagName.text === 'fieldset') locks.push(lockOf(element, gate, aliases, saves))
  }
  return '(not (or ' + locks.join(' ') + '))'
}

function tagAvailability(tag, gate, aliases, fn, branches, saves) {
  if (tag.tagName.text === 'WriteButton') imported(aliases.tree, 'WriteButton', 'components/shared/AccessControls')
  if (tag.tagName.text === 'Button') imported(aliases.tree, 'Button', 'components/ui/button')
  if (tag.tagName.text === 'Saves') {
    imported(aliases.tree, 'Saves', 'components/shared/SettingRows')
    assert.equal(prop(tag, 'primary'), undefined)
  }
  assert.equal(prop(tag, 'asChild'), undefined)
  return availableAt(tag, gate, aliases, fn, branches, [lockOf(tag, gate, aliases, saves)], saves)
}

// Follow callers that can defeat the child gate by passing stale admission,
// an unconditional permission, or a pending state from the wrong request.
function callerClaims(read, claim, gate) {
  const page = read('pages/ProjectPage')
  const content = owner(page, 'ProjectPageContent')
  imported(page, 'useAccount', 'contexts/account-context')
  const account = only(content.body.statements.filter(s => ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Const))
    .flatMap(s => [...s.declarationList.declarations])
    .filter(d => ts.isObjectBindingPattern(d.name) && d.name.elements.some(f => !f.propertyName && f.name.text === 'canWrite' && !f.initializer)),
    'project write permission')
  assert.ok(ts.isCallExpression(account.initializer) && ts.isIdentifier(account.initializer.expression)
    && account.initializer.expression.text === 'useAccount' && !account.initializer.arguments.length)
  const sweep = singleTag(content, 'ProjectSweepConfirmation')
  assert.ok(matches(prop(sweep, 'onConfirm'), 'handleTriggerRun'))
  const confirmation = condition(local(content.body, 'confirmationAllowed'), { tree: page })
  const disabled = condition(prop(sweep, 'disabled'), { expanded: new Map([['confirmationAllowed', confirmation]]) })
  const button = only(actions(owner(page, 'ProjectSweepConfirmation'), 'onConfirm'), 'sweep confirmation')
  const available = enabled(button, gate, {
    tree: page,
    paths: new Map([['preview', path(prop(sweep, 'preview'))]]),
    expanded: new Map([
      ['disabled', disabled],
      ['previewPending', condition(prop(sweep, 'previewPending'), {})],
      ['previewFailed', condition(prop(sweep, 'previewFailed'), {})],
    ]),
  })
  claim('current project sweep confirmation', available,
    '(and canWrite sweepConfirmationProject__equals__projectName showVisibilityChecks readiness__string_ready runPreview_data__opt__canStart__true (not (or managedSweeps triggerRunMutation_isPending hasActiveVisibilitySweep sweepsOnHold runPreview_isFetching runPreview_isError)))')
  const runs = read('pages/RunsPage')
  const runsPage = owner(runs, 'RunsPage')
  const sheet = singleTag(runsPage, 'RunCheckSheet')
  const canOperate = condition(local(runsPage.body, 'canOperate'), {
    expanded: new Map([
      ['embed', condition(local(runsPage.body, 'embed'), {})],
      ['demo', condition(local(runsPage.body, 'demo'), {})],
    ]),
  })
  const canRunChecks = condition(local(runsPage.body, 'canRunChecks'), {
    expanded: new Map([
      ['canOperate', canOperate],
      ['managedChecks', condition(local(runsPage.body, 'managedChecks'), {})],
    ]),
  })
  const checksAllowed = '(and canWrite (not (or isEmbed__called isPublicDemo__called isDashboardManagedSweeps__called)))'
  const sheetRendered = rendered(sheet, { expanded: new Map([['canRunChecks', canRunChecks]]) }, runsPage)
  claim('runs page check sheet gate', sheetRendered, checksAllowed)
  // Run again and Stop on one project's checks follow the same gate as the sheet they open.
  claim('runs page check row gate', condition(prop(singleTag(runsPage, 'ChecksProjectRow'), 'canOperate'), { expanded: new Map([['canRunChecks', canRunChecks]]) }), checksAllowed)
  const checkSheet = owner(runs, 'RunCheckSheet')
  const multiBtn = only(actions(checkSheet, 'handleMultiSubmit'), 'multi project check submit')
  claim('all projects check submit', '(and ' + sheetRendered + ' ' + tagAvailability(multiBtn, gate, { tree: runs }, checkSheet, true) + ')',
    '(and canWrite mode__string_all (not (or isEmbed__called isPublicDemo__called isDashboardManagedSweeps__called isSubmitting anyMultiLoading selectedEntries_length__zero)))')
  const singleBtn = only(actions(checkSheet, 'handleSingleSubmit'), 'single project check submit')
  claim('single project check submit', '(and ' + sheetRendered + ' ' + tagAvailability(singleBtn, gate, { tree: runs }, checkSheet, true) + ')',
    '(and canWrite singlePreview__opt__canStart singlePreview_previewToken (not (or isEmbed__called isPublicDemo__called isDashboardManagedSweeps__called mode__string_all isSubmitting)))')

  const directory = 'components/project/advanced-measurement/'
  const section = read(directory + 'AdvancedMeasurementSection')
  const setup = read(directory + 'AdvancedMeasurementSetup')
  imported(page, 'AdvancedMeasurementSection', 'router/sections')
  const router = read('router/sections', '.ts')
  const lazy = local(router, 'AdvancedMeasurementSection')
  assert.ok(ts.isCallExpression(lazy) && lazy.expression.text === 'lazyRouteComponent')
  const [load, symbol] = lazy.arguments
  assert.ok(ts.isArrowFunction(load) && ts.isCallExpression(load.body) && load.body.expression.kind === ts.SyntaxKind.ImportKeyword)
  assert.ok(ts.isStringLiteral(symbol) && symbol.text === 'AdvancedMeasurementSection')
  const module = only(load.body.arguments, 'lazy component import')
  assert.ok(ts.isStringLiteral(module))
  assert.equal(resolve(dirname(router.fileName), module.text), resolve('apps/web/src/' + directory + symbol.text + '.js'))
  imported(section, 'AdvancedMeasurementSetup', directory + 'AdvancedMeasurementSetup')
  const entry = singleTag(content, 'AdvancedMeasurementSection')
  const pageProps = new Map(['canEdit', 'sweepActive'].map(key => [key, condition(prop(entry, key), {})]))
  const panel = owner(section, 'AdvancedMeasurementSection')
  assert.ok(!entry.attributes.properties.some(ts.isJsxSpreadAttribute))
  for (const name of pageProps.keys()) {
    const item = only(panel.parameters[0].name.elements.filter(p => p.name.text === name), name)
    assert.ok(!item.propertyName && !item.dotDotDotToken)
  }
  const wrapper = owner(setup, 'AdvancedMeasurementSetup')
  const returned = only(wrapper.body.statements, 'setup render')
  assert.ok(ts.isReturnStatement(returned))
  const wizard = singleTag(wrapper, 'AdvancedMeasurementSetupWizard')
  const child = only(wizard.parent.children.filter(ts.isJsxExpression), 'setup step').expression
  assert.ok(ts.isCallExpression(child) && ts.isIdentifier(child.expression) && child.expression.text === 'stepContent')
  const argument = only(child.arguments, 'setup props')
  const parameter = only(wrapper.parameters, 'setup input')
  assert.ok(ts.isIdentifier(argument) && ts.isIdentifier(parameter.name) && argument.text === parameter.name.text)
  const steps = owner(setup, 'stepContent')
  assert.equal(only(steps.parameters, 'step input').name.text, 'props')
  function step(name, component, file) {
    const tag = only(tagsIn(panel, item => item.tagName.text === 'AdvancedMeasurementSetup' && prop(item, name)), name)
    assert.ok(!tag.attributes.properties.some(ts.isJsxSpreadAttribute))
    imported(setup, component, directory + file)
    const child = only(tagsIn(steps, item => item.tagName.text === component), component)
    const spread = only(child.attributes.properties.filter(ts.isJsxSpreadAttribute), name)
    assert.equal(path(spread.expression), 'props_' + name)
    const fields = prop(tag, name)
    assert.ok(!fields.properties.some(item => prop(child, item.name.text)), 'overridden ' + name + ' props')
    const role = local(steps.body, path(prop(child, 'access')))
    function viewer(node) {
      if (ts.isAsExpression(node)) return viewer(node.expression)
      assert.ok(ts.isStringLiteral(node) && ['viewer', 'editor'].includes(node.text))
      return String(node.text === 'viewer')
    }
    const canEdit = condition(prop(tag, 'canEdit'), { expanded: pageProps })
    const source = condition(role.condition, { expanded: new Map([['props_canEdit', canEdit]]) })
    claim(name + ' access', '(ite ' + source + ' ' + viewer(role.whenTrue) + ' ' + viewer(role.whenFalse) + ')', '(not canWrite)')
    return fields
  }
  step('pages', 'AdvancedMeasurementImportStep', 'SetupImport')
  step('properties', 'AdvancedMeasurementPropertiesStep', 'SetupProperties')
  // Only an answer about exactly this version and this selection can open a control.
  function answered(value, build, preview, term) {
    assert.ok(ts.isConditionalExpression(value) && value.whenFalse.kind === ts.SyntaxKind.NullKeyword)
    assert.ok(ts.isCallExpression(value.whenTrue) && value.whenTrue.expression.text === build)
    assert.equal(path(only(value.whenTrue.arguments, build)), preview)
    claim('matching ' + preview, condition(value.condition, {}), term)
  }
  const queries = step('queries', 'AdvancedMeasurementQueriesStep', 'SetupQueries')
  answered(field(queries, 'assignmentImpact'), 'assignmentImpactFor', 'assignmentPreview',
    '(and (not needsEngine) assignmentPreview assignmentPreview_draftEtag__equals__etag assignmentPreviewSelectionKey__equals__assignmentPreviewKey)')
  answered(field(field(queries, 'marketRouting'), 'impact'), 'marketImpactFor', 'marketPreview',
    '(and marketPreview marketPreview_draftEtag__equals__etag marketPreviewSelectionKey__equals__marketPreviewKey)')
  const review = step('review', 'AdvancedMeasurementReviewStep', 'SetupReview')
  claim('publication admission', condition(field(review, 'canPublish'), { expanded: pageProps }),
    '(not (or reviewed__null busyAction hasActiveVisibilitySweep))')
}

export function domClaims() {
  const { api, release } = acquireParser()
  const leases = new Map()
  const read = (file, extension = '.tsx') => {
    const source = resolve('apps/web/src/' + file + extension)
    if (!leases.has(source)) leases.set(source, api.createSourceFileFromFile(source))
    return leases.get(source).sourceFile
  }
  const claims = []
  function claim(name, actual, expected) {
    const variables = {}
    for (const term of [actual, expected]) {
      for (const token of term.match(/[a-z]\w*/gi)) {
        if (!['not', 'and', 'or', 'true', 'false', 'ite'].includes(token)) variables[token] = token.endsWith('__count') ? 'Int' : 'Bool'
      }
    }
    claims.push({ name: 'JSX ' + name, actual, expected, variables })
  }
  try {
    const gate = writeGate(read)
    const saves = savesGate(read)
    emptyStateSlot(read)
    claim('account write access', '(not ' + gate + ')', '(and canWrite (not disabled))')
    accountClaims(read, claim, gate)
    callerClaims(read, claim, gate)
    function check(file, component, action, allowed, { count = 1, expand = [], paths = [], branches = false } = {}) {
      const name = component + '.' + action
      const fn = owner(read(file), component)
      const aliases = { tree: read(file), expanded: new Map(), paths: new Map() }
      for (const key of paths) aliases.paths.set(key, path(local(fn.body, key), aliases))
      for (const key of expand) aliases.expanded.set(key, condition(local(fn.body, key), aliases))
      const tags = actions(fn, action)
      assert.equal(tags.length, count, name)
      const terms = tags.map(tag => tagAvailability(tag, gate, aliases, fn, branches, saves))
      if (Array.isArray(allowed)) {
        assert.equal(terms.length, allowed.length, name)
        terms.forEach((term, i) => claim(name + '#' + i, term, allowed[i]))
      } else if (branches) claim(name, terms.length === 1 ? terms[0] : '(or ' + terms.join(' ') + ')', allowed)
      else terms.forEach((term, i) => claim(name + '#' + i, term, allowed))
    }
    const project = 'components/project/'
    const portfolio = project + 'advanced-measurement/'
    const setup = 'components/setup/'
    const settings = 'components/settings/'
    const track = project + 'DiscoverySection'
    const providers = settings + 'ProviderConfigForm'

    check('components/auth/AuthGate', 'AuthGate', 'submit:handleAccountSignIn', '(and name__trim password (not submitting))')
    check('components/auth/AuthGate', 'AuthGate', 'submit:handleSetup',
      '(and (not submitting) (> password__trim_length__count 7) password__equals__confirmPassword (or (not setupNeedsRootKey) setupRootKey__trim_length__positive))',
      { paths: ['trimmedPassword'], expand: ['setupFormIsValid'] })
    check('components/auth/AuthGate', 'AuthGate', 'submit:handleLogin', '(and password__trim (not submitting))')
    check('pages/OnboardingSetupPage', 'NewProjectSetupBody', 'submit:submit', '(and identity localeValid (not creating))')
    check(project + 'EmbedQueriesSection', 'EmbedQueriesSection', 'submit:onAdd',
      '(and busy__null draft__trim (not atLimit))')
    check(project + 'EmbedQueriesSection', 'EmbedQueriesSection', 'onUndo', '(and busy__null (not atLimit))')
    check(project + 'EmbedQueriesSection', 'EmbedQueriesSection', 'onRemove', 'busy__null')
    check(track, 'TopicCreateForm', 'submit:submit', '(and name__trim (not saving))')
    check(track, 'TopicGroupHeading', 'submit:submitRename', '(and draft__trim (not saving))')
    check(track, 'TopicGroupHeading', 'confirmDelete', '(not saving)')
    check(track, 'FindQueriesSection', 'startMutation_mutate', '(and canWrite (not (or isEmbed__called startMutation_isPending)))', { branches: true })
    // One Edit and one Remove button per tracked query row.
    for (const action of ['openEdit', 'openRemoval']) {
      check(track, 'TrackedQueriesWorkspace', action, '(and canWrite (not isCommitting))')
    }
    check(track, 'TrackedQueriesWorkspace', 'openAdd', '(and canWrite (not isCommitting))')
    // Review stays on while input is missing: pressing it says what, at the field that needs it.
    check(track, 'ComposerActions', 'onReview', '(and canWrite (not isPreviewing))')
    check(track, 'TrackingPreview', 'onConfirm', '(and canWrite (not (or preview_diff_noOp sweepActive isCommitting)))', { expand: ['hasChanges'] })

    // Initial and resumed setups may launch work only with affirmative, current admission.
    const ready = '(and runPreview_data__opt__canStart__true (not (or runSaving launchBlockedReason runPreview_isFetching runPreview_isError)))'
    check(setup + 'AiVisibilitySetupPanel', 'PanelSteps', 'handleLaunchRun', ready)
    check('pages/SetupPage', 'ReadySetupPage', 'handleLaunchRun', ready, { count: 2 })
    check('pages/SetupPage', 'ReadySetupPage', 'handleCreateProject', '(and slug domain (not projectSaving))')
    check('pages/SetupPage', 'ReadySetupPage', 'handleSaveGeminiKey', '(and geminiKey__trim (not geminiSaving))')
    check('pages/SetupPage', 'ReadySetupPage', 'handleSaveCompetitors', '(not competitorsSaving)')
    check('pages/SetupPage', 'ReadySetupPage', 'resetDraft',
      '(and (or (not resumeProjectName) resumeQueriesQuery_isSuccess) (not (or projectSaving queries_saving competitorsSaving runSaving)))')
    check(setup + 'SetupQueriesForm', 'SetupQueriesForm', 'queries_generate', '(and queries_selectedProvider (not (or queries_generating queries_saving)))')
    check(setup + 'SetupQueriesForm', 'SetupQueriesForm', 'queries_save', '(not (or queries_saving queries_generating count__zero queries_conflictingQueries))')
    check(setup + 'AiEnginesSection', 'EngineStatus', 'connectionTests_test',
      '(and providerReadiness__true connectionNames_length__positive (not (or engines_providerFormVisible connectionTests_testing)))', { branches: true })
    check('pages/ProjectPage', 'ProjectSweepConfirmation', 'onConfirm',
      '(and canWrite preview__opt__canStart__true (not (or disabled previewPending previewFailed)))')
    check('pages/ProjectPage', 'ProjectPageContent', 'handleAddQueries', '(and canWrite queriesToAdd_length (not querySaving))')
    check('pages/ProjectPage', 'SearchConsoleSection', 'handleRefresh', '(and canWrite refreshState__string_idle (not loading))')
    check(project + 'ScheduleSection', 'ScheduleKindRow', 'handleSave',
      '(and (not saving) (not scheduleChangedElsewhere) (or draft_repeat__string_none (and timing (not (or previewQuery_isPending previewQuery_isError)))))')
    check(project + 'ScheduleSection', 'ScheduleKindRow', 'handleTogglePause',
      '(and canWrite schedule (not (or isEmbed__called isPublicDemo__called managed saving)))',
      { branches: true, expand: ['embed', 'demo', 'canManageSchedule'] })

    // Research edits also inherit the outer fieldset's pending states.
    check(project + 'ResearchQueriesSection', 'ResearchBatchComposer', 'props_onSubmit',
      '(and props_researchAllowed props_settingsReady props_projectReady provider resolvedModel setupErrors_length__zero rowErrors_length__zero (or mode__string_once (not preview__null)) (not (or props_isEmbed props_isPending saveMutation_isPending)))',
      { expand: ['canRun'] })
    check(project + 'ResearchQueriesSection', 'ResearchBatchComposer', 'savePattern',
      '(and source__trim saveName__trim (not (or props_isPending saveMutation_isPending)))')
    check(project + 'ResearchQueriesSection', 'ResearchBatchComposer', 'createPreview',
      '(and props_projectReady (not (or saveMutation_isPending props_isPending)))')
    const pages = { branches: true, expand: ['viewer', 'locked'] }
    check(portfolio + 'SetupImport', 'AdvancedMeasurementImportStep', 'submit:onReadSitemap',
      '(and draft_sitemapUrl__trim (not (or access__string_viewer manual isBusy isReading)))', pages)
    check(portfolio + 'SetupImport', 'AdvancedMeasurementImportStep', 'submit:onImportPattern',
      '(and draft_sitemapUrl__trim (or draft_examplePropertyUrl__trim draft_propertyPathPattern__trim) (not (or access__string_viewer manual isBusy isReading)))', pages)
    check(portfolio + 'SetupImport', 'AdvancedMeasurementImportStep', 'onImportFolders',
      '(and picked_length__positive (not (or access__string_viewer manual isBusy isReading)))', pages)
    check(portfolio + 'SetupImport', 'AdvancedMeasurementImportStep', 'onContinue',
      '(and (or manual (not picked_length__positive)) (not (or access__string_viewer propertyCount__zero isBusy isReading)))', pages)
    check(portfolio + 'AddPropertyForm', 'AddPropertyForm', 'submit:add', '(and name__trim (not saving))')
    check(portfolio + 'DraftNamesForm', 'DraftNamesForm', 'submit:save', '(not (or saving unnamed))')
    check(portfolio + 'SetupProperties', 'AdvancedMeasurementPropertiesStep', 'onContinue',
      '(not (or access__string_viewer included_length__zero isBusy))', { branches: true, expand: ['viewer'] })
    check(portfolio + 'SetupProperties', 'AddToGroup', 'submit:createGroup', '(and open name__trim (not disabled))', { branches: true })
    check(portfolio + 'SetupProperties', 'GroupCard', 'submit:saveGroup', '(and editing name__trim (not (or readOnly isBusy)))', { branches: true })
    check(portfolio + 'SetupProperties', 'GroupCard', 'onRemove',
      '(not (or editing readOnly isBusy group_hasSubgroups))', { branches: true })
    check(portfolio + 'PropertyNamesEditor', 'PropertyNamesSection', 'openEditor',
      '(and canWrite (not (or editing draftQuery_isFetching projectQuery_isPending)))', { branches: true, expand: ['ready'] })
    check(portfolio + 'PropertyNamesEditor', 'PropertyNamesSection', 'submit:save_mutate',
      '(and canWrite (not save_isPending))')
    check(portfolio + 'AdvancedMeasurementSetupWizard', 'AdvancedMeasurementSetupWizard', 'onDiscard',
      '(and hasDraft canEdit onDiscard discardArmed (not isBusy))', { branches: true })
    check(portfolio + 'AdvancedMeasurementSection', 'AdvancedMeasurementSection', 'restartStaleDraft', '(not busyAction__string_restart)')
    check(portfolio + 'AdvancedMeasurementLanding', 'AdvancedMeasurementLanding', 'onOpenSetup',
      '(and mode_setupAction__string_republish canEdit onOpenSetup (not (or report isOpeningSetup)))', { branches: true })
    check(portfolio + 'AdvancedMeasurementOverview', 'AdvancedMeasurementOverview', 'onRunMeasurement',
      '(and canEdit classReportingAvailable onRunMeasurement (not (or isViewLoading isRunningMeasurement)))', { branches: true })
    check(portfolio + 'AdvancedMeasurementOverview', 'AdvancedMeasurementOverview', 'onRepublishSetup',
      '(and canEdit onRepublishSetup (not (or classReportingAvailable isViewLoading isRepublishingSetup)))', { branches: true })
    check(portfolio + 'SetupMarkets', 'MarketEditor', 'submit:save',
      '(and editing_name__trim (not (or disabled saving selected_length__zero)))')
    check(portfolio + 'SetupMarkets', 'MarketRouting', 'routing_onSave',
      '(and impact (not (or impact_changedMeasurements__zero isBusy)))')
    check(portfolio + 'AddQueries', 'AddQueries', 'submit:addList',
      '(and saving__null (not (or isBusy texts_length__zero)))', { expand: ['locked'] })
    check(portfolio + 'AddQueries', 'AddQueries', 'submit:addPattern',
      '(and onAddPerProperty saving__null (not (or isBusy perProperty_length__zero)))', { branches: true, expand: ['locked'] })
    check(portfolio + 'SetupQueries', 'AdvancedMeasurementQueriesStep', 'onAssign',
      '(and selectedQueryIds_length__positive assignmentImpact (not (or access__string_viewer editing needsEngine isBusy)))',
      { branches: true, expand: ['viewer', 'hasSelection'] })
    check(portfolio + 'SetupQueries', 'AdvancedMeasurementQueriesStep', 'onContinue',
      '(not (or access__string_viewer assigned_length__zero isBusy))', { branches: true, expand: ['viewer'] })
    check(portfolio + 'SetupQueries', 'QueryProperties', 'submit:save', '(not (or isBusy propertyIds_length__zero))')
    check(portfolio + 'GroupMembershipImport', 'GroupMembershipImportPanel', 'value_onReview',
      '(and value_csv__trim_length__positive (not (or value_isApplying value_isReviewing)))', { expand: ['canReview'] })
    // Either path may apply matches, but exceptions require acknowledgement
    // of this exact preview. A prior checksum cannot authorize a changed CSV.
    check(portfolio + 'GroupMembershipImport', 'GroupMembershipImportPanel', 'value_onApply',
      '(and preview matchedRows_length__positive (not value_isApplying) (or (not attentionCount__positive) (and (not preview__null) acknowledgedPreview__equals__preview_previewChecksum)))',
      { branches: true, count: 2, expand: ['canApply', 'skippedRowsAcknowledged'] })
    check(portfolio + 'SetupReview', 'AdvancedMeasurementReviewStep', 'onPublish',
      '(and canPublish openIssue__null (not (or access__string_viewer unchanged isPublishing)))', { branches: true, expand: ['viewer'] })

    // Never overlap file activation, pending imports and a source switch.
    const unlocked = '(not (or upload_busy switching confirmSwitch))'
    for (const action of ['upload_retry', 'upload_removeFile', 'upload_clear', 'upload_start']) {
      check('components/server-traffic/AccessLogImportForm', 'AccessLogImportForm', action,
        action === 'upload_start' ? '(and hasQueued ' + unlocked + ')' : unlocked, { expand: ['locked'] })
    }
    // The scan confirmation button needs a chosen scope and loaded main domain.
    check(project + 'SiteHealthSection', 'SiteHealthSection', 'startScan',
      '(and canWrite expectedMainDomain (not (or runMutation_isPending activeRunWithoutPublishedMap conflictingActiveAudit exactProgressActive exactProgressPending projectQuery_isPending)))',
      { count: 1, expand: ['scanBusy'] })
    check(project + 'SentimentSection', 'SentimentSettingsEditor', 'submit_mutate',
      '(and canWrite settings_actions_backfill preview preview_previewToken (not (or preview_eligibleAssessments__zero inspect_isPending save_isPending submit_isPending)))',
      { branches: true, expand: ['pending'] })
    check(project + 'SentimentSection', 'SentimentSettingsEditor', 'submit:save_mutate',
      '(and canWrite (not (or inspect_isPending save_isPending submit_isPending)))', { expand: ['pending'] })
    check(project + 'SentimentSection', 'SentimentSettingsEditor', 'inspect_mutate',
      '(and settings_actions_backfill settings_enabled settings_ready runId (not (or inspect_isPending save_isPending submit_isPending)))',
      { branches: true, expand: ['pending'] })
    check(project + 'ConversionIntegrityWorkspace', 'DisconnectConnection', 'disconnect',
      '(and canWrite (not (or disabled disconnecting)))')
    check(project + 'ConversionIntegrityWorkspace', 'ConversionIntegrityWorkspace', 'submit:beginGoogleAdsOAuth',
      '(and canWrite (not googleAdsOauthMutation_isPending))')
    check(project + 'ConversionIntegrityWorkspace', 'ConversionIntegrityWorkspace', 'submit:createContract',
      '(and canWrite (not createContractMutation_isPending))')
    check(project + 'ConversionIntegrityWorkspace', 'ConversionIntegrityWorkspace', 'saveGoogleAdsSelection',
      '(and canWrite googleAdsCustomerId (not (or googleAdsSelectionMutation_isPending googleAdsCustomersQuery_isLoading googleAdsCustomersQuery_isError googleAdsSavedCustomerUnavailable)))')
    check(project + 'ConversionIntegrityWorkspace', 'ConversionIntegrityWorkspace', 'saveGtmSelection',
      '(and canWrite gtmAccountId gtmContainerId (or (not gtmWorkspaceId) (not gtmWorkspacesQuery_isLoading)) (not (or gtmSelectionFetchBlocked gtmSavedSelectionUnavailable gtmSelectionMutation_isPending gtmAccountsQuery_isLoading gtmContainersQuery_isLoading)))')
    check(project + 'BingSection', 'BingSection', 'handleConnect', '(and canWrite apiKeyInput__trim)')
    check(project + 'BingSection', 'BingFirstSyncCard', 'handleSync', '(and canWrite (not (or running starting)))')
    check(project + 'BingSection', 'BingIndexCard', 'submit', '(and canWrite (not submitting))', { count: 2 })
    check(project + 'BingSection', 'BingIndexCard', 'inspect', '(and canWrite inspectionUrl__trim (not inspecting))')
    check(project + 'BingSection', 'BingSection', 'handleDisconnect', 'canWrite', { count: 2 })
    check(project + 'BingSection', 'BingWorkspace', 'onDisconnect', 'canWrite')
    check(project + 'ProjectConnectionsTab', 'ProjectConnectionsTab', 'gbpDiscoverMutation_mutate',
      '(and canWrite isAdmin gbpConn hasAnyConnected (not (or isEmbed__called isPublicDemo__called gbpDiscoverMutation_isPending)) (or awaitingGbpDiscovery (and (not confirmDisconnect__string_c_gbp) gbpLocations_length__positive)))',
      { branches: true, count: 2, expand: ['embed', 'demo', 'editable'] })
    check(project + 'ProjectConnectionsTab', 'ProjectConnectionsTab', 'gbpSyncMutation_mutate',
      '(and canWrite gbpConn hasAnyConnected (not (or isEmbed__called isPublicDemo__called (and isAdmin confirmDisconnect__string_c_gbp) gbpSyncMutation_isPending hasActiveRun__gbp_sync)))',
      { branches: true, expand: ['embed', 'demo', 'editable'] })
    check(project + 'ProjectConnectionsTab', 'ProjectConnectionsTab', 'gbpDisconnectMutation_mutate',
      '(and canWrite isAdmin gbpConn hasAnyConnected confirmDisconnect__string_c_gbp (not (or isEmbed__called isPublicDemo__called gbpDisconnectMutation_isPending)))',
      { branches: true, expand: ['embed', 'demo', 'editable'] })
    check(project + 'GscSection', 'GscWorkspace', 'handleInspect',
      '(and inspectionUrl__trim gscConn__opt__propertyId (not inspecting))')
    check(project + 'GscSection', 'GscWorkspace', 'handleSaveProperty',
      '(and canQueryGoogle selectedProperty properties__some_siteUrl_equals__selectedProperty (not (or propertiesLoading savingProperty)))', { expand: ['canSaveProperty'] })
    check(project + 'GscSection', 'GscWorkspace', 'handleSync', '(and gscConn_propertyId (not triggerGscSyncMutation_isPending))')
    check(project + 'GscSection', 'GscWorkspace', 'handleRequestIndexing', '(and (not requestingIndexing) (not builtInSignIn))', { count: 3 })
    check(project + 'Ga4ServiceAccountForm', 'Ga4ServiceAccountForm', 'handleConnect', '(and propertyId__trim keyJson (not connecting))')
    check(project + 'SeoDataSection', 'UpdateRankingsSheet', 'handleStartUpdate',
      '(and (or (not sent__null) (and current__opt__availability__equals__SeoAvailability_ready (not latestRunError))) (not (or busy activeRun sourceIssue checkAgain)))',
      { branches: true, expand: ['ready'] })
    check(project + 'BacklinksSection', 'BacklinksSection', 'handleReadNewestRelease',
      '(and canWrite (not (or embedded publicDemo summary loading loadError (and installStatus (not installStatus_duckdbInstalled)) extracting activeRun runningSync)))',
      { branches: true, expand: ['canEdit'] })
    check('pages/BacklinksPage', 'BacklinksPage', 'handleSync',
      '(and status__opt__duckdbInstalled (or releaseInput__trim latestAvailable) (not (or loading syncing)))')
    check(project + 'NotificationsSection', 'NotificationsSection', 'handleAdd',
      '(and webhookUrl__trim (not (or saving newEvents_length__zero)))')
    check(project + 'ProjectEngineSettingsSection', 'ProjectEngineEditor', 'save', [
      '(and hasUnsavedChanges (not saving) (or automatic (not selected_length__zero)))',
      '(and hasUnsavedChanges (not saving))',
    ], { count: 2 })
    check(project + 'ProjectSettingsSection', 'ProjectSettingsSection', 'handleAddLocation',
      '(and newLocValid (not locationWorking))')
    check(project + 'ProjectSettingsSection', 'ProjectSettingsSection', 'handleDelete',
      '(and canChange (not deleting))', { branches: true })
    check('components/shared/OpenRouterModelPicker', 'OpenRouterModelPicker', 'addManual',
      '(and manual__trim (not (or disabled submitting)))', { expand: ['busy'] })
    check('components/shared/OpenRouterModelPicker', 'OpenRouterModelPicker', 'submit',
      '(and (or inline open) (not (or disabled submitting)) (ite editor (and changed (or editor_canClear draft_length)) (not candidates_length__zero)))',
      { branches: true, count: 2, expand: ['busy'] })
    check(providers, 'ProviderConnectionEditor', 'connectionTest_test',
      '(and connection_configured (not (or saving dirty connectionTest_testing)))', { branches: true })
    check(providers, 'ProviderConnectionEditor', 'submit:save', '(and dirty (not (or saving connectionTest_testing)))')
    check(providers, 'NewProviderConfigForm', 'handleSave',
      '(and (not saving) (or (and providerName__toLowerCase__string_local baseUrl__trim_length__positive) (and (not providerName__toLowerCase__string_local) apiKey__trim_length__positive)))',
      { expand: ['isLocal', 'canSave'] })
    check(settings + 'GoogleOAuthConfigForm', 'GoogleOAuthConfigForm', 'handleSave',
      '(and clientId__trim_length__positive clientSecret__trim_length__positive (not saving))', { expand: ['canSave'] })
    {
      const tree = read(providers)
      const editorFn = owner(tree, 'V8ConnectedEngineEditor')
      const branch = only(editorFn.body.statements.filter(s => ts.isIfStatement(s)
        && condition(s.expression, {}) === '(and disconnecting disconnecting_name__equals__connection_name)'), 'V8ConnectedEngineEditor disconnect branch')
      const blocked = condition(local(branch.thenStatement, 'blocked'), {})
      const btn = only(actions(editorFn, 'onConfirmDisconnect'), 'V8ConnectedEngineEditor.onConfirmDisconnect')
      const term = tagAvailability(btn, gate, { tree, expanded: new Map([['blocked', blocked]]) }, editorFn, true, saves)
      claim('V8ConnectedEngineEditor.onConfirmDisconnect', term,
        '(and disconnecting disconnecting_name__equals__connection_name disconnecting_capabilities_disconnect (not (or busy disconnecting_blockers__some_code_outstanding_batches)))')
    }
    check(providers, 'CdpConnectedRowEditor', 'onConfirmDisconnect',
      '(and disconnecting_capabilities_disconnect (not busy))')
    // Batch identity cannot change while provider jobs remain outstanding.
    const editable = '(not (or saving connection_blockers__some_code_outstanding_batches))'
    for (const [input, supported] of [
      ['apiKey', '(and capabilities_apiKey (not clearKey))'],
      ['clearKey', '(and capabilities_clearApiKey connection_apiKeyConfigured)'],
      ['inheritEndpoint', '(and capabilities_resetBaseUrl (or capabilities_baseUrl connection_baseUrl))'],
      ['baseUrl', '(and capabilities_baseUrl (not inheritEndpoint))'],
      ['inheritModel', 'capabilities_model'],
      ['model', '(and capabilities_model (or heading (not inheritModel)))'],
    ]) {
      check(providers, 'ProviderConnectionEditor', 'input:' + input, '(and ' + editable + ' ' + supported + ')',
        { branches: true, expand: ['batchPending'] })
    }
    return claims
  } finally {
    for (const lease of leases.values()) lease.dispose()
    release()
  }
}
