// Check the native disabled state of named actions *when rendered*. Translate
// JSX, including enclosing fieldsets, and the shared write gate. Inputs are
// truth values at render time. This does not model React scheduling, rendering
// conditions, browser events, requests or authorization at the server.
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import * as ts from 'typescript/ast'
import { API } from 'typescript/sync'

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

function path(node) {
  if (ts.isIdentifier(node)) {
    assert.match(node.text, /^[a-z][a-z0-9]*$/i)
    return node.text
  }
  if (ts.isPropertyAccessExpression(node)) return path(node.expression) + (node.questionDotToken ? '__opt__' : '_') + path(node.name)
  if (ts.isCallExpression(node) && !node.questionDotToken && !node.expression.questionDotToken && node.expression.name?.text === 'trim' && !node.arguments.length) return path(node.expression.expression) + '__trim'
  throw new Error('Unsupported JSX input ' + ts.SyntaxKind[node.kind])
}

// Inline the actual preview and research decisions, including the arguments
// selected by the component. Accept only straight-line guards and a return.
function invoke(call, tree) {
  const fn = owner(tree, call.expression.text)
  assert.ok(!fn.asteriskToken && !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))
  assert.equal(call.arguments.length, fn.parameters.length)
  const inputs = new Map()
  fn.parameters.forEach((param, i) => {
    assert.ok(ts.isIdentifier(param.name) && !param.initializer && !param.dotDotDotToken)
    const name = param.name.text
    const arg = call.arguments[i]
    if (ts.isObjectLiteralExpression(arg)) {
      for (const item of arg.properties) {
        assert.ok(ts.isPropertyAssignment(item) && ts.isIdentifier(item.name))
        const key = name + '_' + item.name.text
        assert.ok(!inputs.has(key))
        inputs.set(key, item.initializer)
      }
    } else inputs.set(name, arg)
  })
  const body = [...fn.body.statements]
  const last = body.pop()
  assert.ok(ts.isReturnStatement(last) && last.expression)
  const terms = body.map(stmt => {
    assert.ok(ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isReturnStatement(stmt.thenStatement))
    assert.equal(stmt.thenStatement.expression.kind, ts.SyntaxKind.FalseKeyword)
    return '(not ' + condition(stmt.expression, { inputs }) + ')'
  })
  return '(and ' + [...terms, condition(last.expression, { inputs })].join(' ') + ')'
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
  if (ts.isCallExpression(node) && ['canRunResearch', 'sweepPreviewAllowsStart'].includes(node.expression.text)) {
    return invoke(node, aliases.tree)
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return '(' + (op === ts.SyntaxKind.BarBarToken ? 'or' : 'and') + ' ' + emit(node.left) + ' ' + emit(node.right) + ')'
    }
    if (op === ts.SyntaxKind.GreaterThanToken && ts.isNumericLiteral(node.right) && node.right.text === '0') return path(node.left) + '__positive'
    assert.ok(op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken)
    let suffix
    if (node.right.kind === ts.SyntaxKind.NullKeyword) suffix = 'null'
    else if (node.right.kind === ts.SyntaxKind.TrueKeyword) suffix = 'true'
    else if (ts.isNumericLiteral(node.right) && node.right.text === '0') suffix = 'zero'
    else if (ts.isStringLiteral(node.right) && /^[a-z]+$/.test(node.right.text)) suffix = 'string_' + node.right.text
    else throw new Error('Unsupported JSX comparison')
    const left = aliases.inputs ? aliases.inputs.get(path(node.left)) : node.left
    assert.ok(left)
    const key = path(left) + '__' + suffix
    return op === ts.SyntaxKind.EqualsEqualsEqualsToken ? key : '(not ' + key + ')'
  }
  if (ts.isCallExpression(node) && node.expression.text === 'Boolean' && node.arguments.length === 1) return emit(node.arguments[0])
  const key = path(node)
  if (aliases.inputs) {
    assert.ok(aliases.inputs.has(key))
    return condition(aliases.inputs.get(key), {})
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
    if (call.statements.length !== 1 || !ts.isExpressionStatement(call.statements[0])) return false
    call = call.statements[0].expression
  }
  if (ts.isVoidExpression(call)) call = call.expression
  return ts.isCallExpression(call) && matches(call.expression, action)
}

function matchesAction(node, action) {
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
  const tags = []
  function visit(node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      && ['Button', 'WriteButton', 'button'].includes(node.tagName.text)
      && matchesAction(node, action)) tags.push(node)
    node.forEachChild(visit)
  }
  visit(fn.body)
  return tags
}

function enabled(tag, gate, aliases) {
  const locks = []
  function lock(element) {
    assert.ok(!element.attributes.properties.some(ts.isJsxSpreadAttribute))
    const expr = condition(prop(element, 'disabled'), aliases)
    locks.push(element.tagName.text === 'WriteButton' ? gate.replace(/\bdisabled\b/g, expr) : expr)
  }
  if (tag.tagName.text === 'WriteButton') imported(aliases.tree, 'WriteButton', 'components/shared/AccessControls')
  if (tag.tagName.text === 'Button') imported(aliases.tree, 'Button', 'components/ui/button')
  assert.equal(prop(tag, 'asChild'), undefined)
  lock(tag)
  for (let parent = tag.parent; parent; parent = parent.parent) {
    if (!ts.isJsxElement(parent)) continue
    const element = parent.openingElement
    assert.notEqual(element.tagName.text, 'legend', 'fieldset exception needs a separate model')
    if (element.tagName.text === 'fieldset') lock(element)
  }
  return '(not (or ' + locks.join(' ') + '))'
}

export function domClaims() {
  const api = new API()
  const leases = new Map()
  const read = file => {
    if (!leases.has(file)) leases.set(file, api.createSourceFileFromFile(resolve('apps/web/src/' + file + '.tsx')))
    return leases.get(file).sourceFile
  }
  const claims = []
  function claim(name, actual, expected) {
    const variables = {}
    for (const term of [actual, expected]) {
      for (const token of term.match(/[a-z]\w*/gi)) {
        if (!['not', 'and', 'or', 'true', 'false', 'ite'].includes(token)) variables[token] = 'Bool'
      }
    }
    claims.push({ name: 'JSX ' + name, actual, expected, variables })
  }
  try {
    const gate = writeGate(read)
    claim('account write access', '(not ' + gate + ')', '(and canWrite (not disabled))')
    function check(file, component, action, allowed, { count = 1, expand = [] } = {}) {
      const name = component + '.' + action
      const fn = owner(read(file), component)
      const aliases = { tree: read(file), expanded: new Map() }
      for (const key of expand) aliases.expanded.set(key, condition(local(fn.body, key), aliases))
      const tags = actions(fn, action)
      assert.equal(tags.length, count, name)
      tags.forEach((tag, i) => claim(name + '#' + i, enabled(tag, gate, aliases), allowed))
    }
    const project = 'components/project/'
    const portfolio = project + 'advanced-measurement/'
    const setup = 'components/setup/'
    const settings = 'components/settings/'
    const review = portfolio + 'SetupQueriesGroupsReview'

    check('components/auth/AuthGate', 'AuthGate', 'submit:handleAccountSignIn', '(and name__trim password (not submitting))')
    check('components/auth/AuthGate', 'AuthGate', 'submit:handleSetup', '(and setupFormIsValid (not submitting))')
    check('components/auth/AuthGate', 'AuthGate', 'submit:handleLogin', '(and password__trim (not submitting))')
    check('pages/OnboardingSetupPage', 'NewProjectSetupBody', 'submit:submit', '(and identity localeValid (not creating))')
    check(project + 'EmbedQueriesSection', 'EmbedQueriesSection', 'submit:onAdd',
      '(and busy__null draft__trim (not atLimit))')
    check(project + 'EmbedQueriesSection', 'EmbedQueriesSection', 'onUndo', '(and busy__null (not atLimit))')
    check(project + 'EmbedQueriesSection', 'EmbedQueriesSection', 'onRemove', 'busy__null')
    check(project + 'DiscoverySection', 'TopicCreateForm', 'submit:submit', '(and name__trim (not saving))')
    check(project + 'DiscoverySection', 'TopicGroupHeading', 'submit:submitRename', '(and draft__trim (not saving))')

    // Initial and resumed setups may launch work only with affirmative, current admission.
    const ready = '(and runPreview_data__opt__canStart__true (not (or runSaving launchBlockedReason runPreview_isFetching runPreview_isError)))'
    check(setup + 'AiVisibilitySetupPanel', 'PanelSteps', 'handleLaunchRun', ready)
    check('pages/SetupPage', 'ReadySetupPage', 'handleLaunchRun', ready, { count: 2 })
    check('pages/SetupPage', 'ReadySetupPage', 'handleCreateProject', '(and slug domain (not projectSaving))')
    check('pages/SetupPage', 'ReadySetupPage', 'resetDraft',
      '(and (or (not resumeProjectName) resumeQueriesQuery_isSuccess) (not (or projectSaving queries_saving competitorsSaving runSaving)))')
    check(setup + 'SetupQueriesForm', 'SetupQueriesForm', 'queries_generate', '(and queries_selectedProvider (not queries_generating))')
    check(setup + 'SetupQueriesForm', 'SetupQueriesForm', 'queries_save', '(not (or queries_saving count__zero))')
    check('pages/RunsPage', 'RunAllConfirmation', 'onConfirm', '(and canWrite (not pending))')
    check('pages/ProjectPage', 'ProjectSweepConfirmation', 'onConfirm',
      '(and canWrite preview__opt__canStart__true (not (or disabled previewPending previewFailed)))')
    check('pages/ProjectPage', 'ProjectPageContent', 'handleAddQueries', '(and canWrite newQueryText__trim (not querySaving))')
    check('pages/ProjectPage', 'SearchConsoleSection', 'handleRefresh', '(and canWrite refreshState__string_idle (not loading))')
    check(project + 'ScheduleSection', 'ScheduleEditor', 'handleSave',
      '(and timingComplete preview_isSuccess preview_data_nextRunAt (not (or preview_isFetching scheduleChangedElsewhere schedulesQuery_isError schedulesQuery_isFetching saving)))',
      { expand: ['previewReady', 'loadFailed'] })

    // Research edits also inherit the outer fieldset's pending states.
    check(project + 'ResearchQueriesSection', 'ResearchBatchComposer', 'props_onSubmit',
      '(and props_researchAllowed props_settingsReady props_projectReady provider resolvedModel setupErrors_length__zero rowErrors_length__zero (or mode__string_once (not preview__null)) (not (or props_isEmbed props_isPending saveMutation_isPending)))',
      { expand: ['canRun'] })
    check(project + 'ResearchQueriesSection', 'ResearchBatchComposer', 'savePattern',
      '(and source__trim saveName__trim (not (or props_isPending saveMutation_isPending)))')
    check(project + 'ResearchQueriesSection', 'ResearchBatchComposer', 'createPreview',
      '(and props_projectReady (not (or saveMutation_isPending props_isPending)))')
    check(portfolio + 'SetupImportProperties', 'PropertiesStep', 'continueSetup',
      '(not (or selectedIds_length__zero isContinuing))')
    check(review, 'AdvancedMeasurementQueriesStep', 'onApplySelectedQueries',
      '(and selectedPropertyCount__positive selectedQueryIds_length__positive assignmentImpactError__null (not (or assignmentImpact__null isPreviewingAssignmentImpact isBusy isApplying)))',
      { expand: ['canApply'] })
    check(review, 'AdvancedMeasurementQueriesStep', 'onRouteMarket',
      '(and marketRoutingError__null marketId marketExecutionOptionId (not (or marketRoutingImpact__null marketRoutingImpact_changedMeasurements__zero isRoutingMarket isPreviewingMarketRouting isBusy)))')
    check(review, 'AdvancedMeasurementQueriesStep', 'onContinue', '(and canContinue (not (or editingMarket isBusy)))')
    check(review, 'AdvancedMeasurementGroupsStep', 'onSaveGroup',
      '(and groupDraft_propertyIds_length__positive groupDraft_name__trim_length__positive (not isSaving))', { expand: ['canSave'] })
    check(review, 'AdvancedMeasurementReviewStep', 'onReviewChanges', '(and canReviewChanges (not (or editingProperty isReviewing)))')
    check(review, 'AdvancedMeasurementReviewStep', 'onPublish', '(and canPublish (not (or isPublishing editingProperty)))')

    // Never overlap file activation, pending imports and a source switch.
    const unlocked = '(not (or upload_busy switching confirmSwitch))'
    for (const action of ['upload_retry', 'upload_removeFile', 'upload_clear', 'upload_start']) {
      check('components/server-traffic/AccessLogImportForm', 'AccessLogImportForm', action,
        action === 'upload_start' ? '(and hasQueued ' + unlocked + ')' : unlocked, { expand: ['locked'] })
    }
    check(project + 'SiteHealthSection', 'SiteHealthSection', 'startScan',
      '(and canWrite (not (or runMutation_isPending exactProgressActive exactProgressPending activeRunWithoutPublishedMap conflictingActiveAudit)))',
      { expand: ['scanBusy'] })
    check(project + 'TechnicalAeoSection', 'TechnicalAeoSection', 'startAudit',
      '(and canWrite (not (or runMutation_isPending trackedAudit activeAudit)))', { count: 2, expand: ['auditBusy'] })
    check(project + 'SentimentSection', 'SentimentSettingsEditor', 'submit_mutate',
      '(and canWrite preview_previewToken (not (or preview_eligibleAssessments__zero inspect_isPending save_isPending submit_isPending)))', { expand: ['pending'] })
    check(project + 'ConversionIntegrityWorkspace', 'ConversionIntegrityWorkspace', 'saveGoogleAdsSelection',
      '(and canWrite googleAdsCustomerId (not (or googleAdsSelectionMutation_isPending googleAdsCustomersQuery_isLoading googleAdsCustomersQuery_isError googleAdsSavedCustomerUnavailable)))')
    check(project + 'ConversionIntegrityWorkspace', 'ConversionIntegrityWorkspace', 'saveGtmSelection',
      '(and canWrite gtmAccountId gtmContainerId (or (not gtmWorkspaceId) (not gtmWorkspacesQuery_isLoading)) (not (or gtmSelectionFetchBlocked gtmSavedSelectionUnavailable gtmSelectionMutation_isPending gtmAccountsQuery_isLoading gtmContainersQuery_isLoading)))')
    check(project + 'BingSection', 'BingSection', 'handleConnect', '(and canWrite (or isAdmin apiKeyInput__trim))')
    check(project + 'BingSection', 'BingFirstSyncCard', 'handleSync', '(and canWrite (not (or running starting)))')
    check(project + 'BingSection', 'BingIndexCard', 'submit', '(and canWrite (not submitting))', { count: 2 })
    check(project + 'GscSection', 'GscWorkspace', 'handleInspect',
      '(and inspectionUrl__trim gscConn__opt__propertyId (not inspecting))')
    check(project + 'ActivitySection', 'Ga4ConnectForm', 'handleConnect', '(and propertyId__trim keyJson (not connecting))')
    check(project + 'SeoDataSection', 'SeoProfileWorkspace', 'refresh',
      '(and overview_data context_available connection (not (or busy active)))')
    check(project + 'BacklinksSection', 'BacklinksSection', 'handleExtract',
      '(and activeRun__null (not extracting))', { count: 3 })
    check('pages/BacklinksPage', 'BacklinksPage', 'handleSync',
      '(and status__opt__duckdbInstalled (or releaseInput__trim latestAvailable) (not syncing))')
    check(project + 'NotificationsSection', 'NotificationsSection', 'handleAdd',
      '(and webhookUrl__trim (not (or saving selectedEvents_length__zero)))')
    check(project + 'ProjectEngineSettingsSection', 'ProjectEngineSettingsSection', 'save',
      '(and (not saving) (or automatic (not selected_length__zero)))')
    check(project + 'ProjectSettingsSection', 'ProjectSettingsSection', 'handleSave',
      '(and displayName__trim canonicalDomain__trim hasChanges (not saving))')
    check(settings + 'ProviderConfigForm', 'ProviderConnectionEditor', 'connectionTest_test',
      '(not (or saving dirty connectionTest_testing))')
    check(settings + 'ProviderConfigForm', 'NewProviderConfigForm', 'handleSave', '(and canSave (not saving))')
    check(settings + 'GoogleOAuthConfigForm', 'GoogleOAuthConfigForm', 'handleSave', '(and canSave (not saving))')
    return claims
  } finally {
    for (const lease of leases.values()) lease.dispose()
    api.close()
  }
}
