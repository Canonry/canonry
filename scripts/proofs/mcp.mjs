// Compose per-argument symbolic origins with the client and SDK summaries.
// A proof covers the destination and identifiers of each direct call when
// reached. It does not establish reachability, HTTP encoding or the payload.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { canonryMcpTools } from '../../packages/canonry/src/mcp/tool-registry.ts'
import { proofSources } from './sources.mjs'
import { call, name } from './syntax.mjs'

const files = ['tool-registry', 'marketing-tools', 'operator-tools', 'project-tools', 'wordpress-tools']
  .map(file => ({ file: 'packages/canonry/src/mcp/' + file + '.ts' }))

// Helpers with their own transport, polling or multi-operation protocols.
// A new indirect handler needs an explicit model or a runtime protocol check.
const indirect = new Map([
  ['canonry_measurement_draft_action', 'runSharedMeasurementDraftAction'],
  ['canonry_projects_overview', 'readPortfolioOverviews'],
  ['canonry_doctor', 'runDoctor'],
  ['canonry_gsc_sitemaps_submit', 'submitGscSitemapsFromMcp'],
  ['canonry_gsc_sync', 'syncGscFromMcp'],
])

// These tools have no options or body. The catalog contract names each
// operation independently. Require one unconditional dispatch with only
// its path arguments, including the exact project and resource IDs.
const pathOnly = new Set([
  'canonry_google_ads_status', 'canonry_google_ads_customers', 'canonry_google_ads_snapshot_get',
  'canonry_google_ads_sync', 'canonry_gtm_status', 'canonry_gtm_accounts', 'canonry_gtm_snapshot_get',
  'canonry_gtm_sync', 'canonry_conversion_tracking_contracts', 'canonry_conversion_tracking_contract_get',
  'canonry_conversion_tracking_integrity',
])

function sourceField(operation, parameter) {
  const segments = operation.split('/')
  const owner = segments[segments.indexOf('{' + parameter + '}') - 1]
  if (parameter === 'name') {
    assert.ok(owner === 'projects' || owner === 'providers', operation)
    return owner === 'projects' ? 'project' : 'provider'
  }
  if (parameter !== 'id') return parameter
  if (operation.includes(' /api/v1/runs/{id}')) return 'runId'
  const aliases = new Map([
    ['insights', 'insightId'], ['sources', 'sourceId'], ['sessions', 'sessionId'],
    ['campaigns', 'campaignId'], ['ad-groups', 'adGroupId'], ['ads', 'adId'],
  ])
  return aliases.get(owner) ?? 'id'
}

function property(node, object) {
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  assert.equal(name(node.expression), object)
  return name(node.name)
}

function destructure(node, locals) {
  assert.ok(ts.isObjectBindingPattern(node))
  for (const binding of node.elements) {
    assert.ok(!binding.initializer)
    if (binding.dotDotDotToken) continue
    const id = name(binding.name)
    assert.ok(!locals.has(id))
    locals.set(id, { field: binding.propertyName ? name(binding.propertyName) : id, binding })
  }
}

function bindings(handler) {
  const [client, input] = handler.parameters
  assert.ok(handler.parameters.length <= 2 && name(client.name) === 'client')
  for (const p of handler.parameters) assert.ok(!p.initializer && !p.dotDotDotToken)
  const locals = new Map()
  if (input) {
    if (ts.isIdentifier(input.name)) {
      assert.equal(name(input.name), 'input')
      locals.set('input', { binding: input })
    } else destructure(input.name, locals)
  }
  if (ts.isBlock(handler.body)) {
    for (const s of handler.body.statements) {
      if (!ts.isVariableStatement(s) || !(s.declarationList.flags & ts.NodeFlags.Const)) continue
      for (const d of s.declarationList.declarations) {
        if (d.initializer && ts.isIdentifier(d.initializer) && d.initializer.text === 'input') {
          assert.ok(input && ts.isIdentifier(input.name))
          destructure(d.name, locals)
        }
        if (d.name.text === 'selection' && ts.isCallExpression(d.initializer) && d.initializer.expression.text === 'canonicalGtmMcpSelection') {
          assert.ok(locals.has('input'))
          const fields = call(d.initializer, 'canonicalGtmMcpSelection', 2).map(n => property(n, 'input'))
          assert.deepEqual(fields, ['accountId', 'containerId'])
          locals.set('selection', { binding: d, fields })
        }
      }
    }
  }
  return locals
}

function checkOrigin(tool, expected, value, locals) {
  if (expected === 'type' && (tool === 'canonry_gsc_set_property' || tool === 'canonry_gsc_set_sitemap')) {
    assert.ok(ts.isStringLiteral(value) && value.text === 'gsc')
    return
  }
  if (tool === 'canonry_agent_webhook_detach' && expected === 'id') {
    // The project has a single agent notification. Its lookup is checked by
    // the protocol test. Verify the field forwarded from the resolved row.
    assert.equal(property(value, 'agentNotification'), 'id')
    return
  }
  if (tool === 'canonry_gtm_containers' && expected === 'accountId') {
    value = call(value, 'canonicalGtmMcpAccountId', 1)[0]
  }
  if (tool === 'canonry_gtm_workspaces' && expected !== 'project') {
    const local = locals.get('selection')
    assert.ok(local.fields.includes(expected) && local.binding.end < value.pos)
    assert.equal(property(value, 'selection'), expected)
    return
  }
  if (ts.isIdentifier(value)) {
    const local = locals.get(name(value))
    assert.ok(local && !local.binding.initializer && local.binding.end < value.pos)
    assert.equal(local.field, expected)
    return
  }
  assert.ok(locals.has('input'))
  assert.equal(property(value, 'input'), expected)
}

function calls(handler, tool, clients) {
  const locals = bindings(handler)
  const used = new Set()
  const protectedNames = new Set(['input', 'client', 'agentNotification', ...locals.keys()])
  function visit(node) {
    // Do not silently follow aliases, bound methods or writable local copies.
    if (ts.isIdentifier(node) && node.text === 'client') {
      const method = property(node.parent, 'client')
      const invoke = node.parent.parent
      assert.ok(ts.isCallExpression(invoke) && !invoke.questionDotToken && invoke.expression === node.parent)
      assert.ok(invoke.arguments.every(arg => !ts.isSpreadElement(arg)))
      const target = clients.get(method)
      assert.ok(target, 'No checked client binding for ' + method)
      if (pathOnly.has(tool)) {
        assert.ok(handler.body === invoke && !handler.modifiers?.length)
        assert.equal(invoke.arguments.length, Object.keys(target.path).length)
      }
      for (const [param, index] of Object.entries(target.path)) {
        assert.ok(invoke.arguments[index], 'Missing ' + param)
        checkOrigin(tool, sourceField(target.operation, param), invoke.arguments[index], locals)
      }
      used.add(target.operation)
    }
    if (ts.isIdentifier(node) && node.text === 'input') {
      const p = node.parent
      if (ts.isCallExpression(p)) {
        // A whole input may leave only in a returned client call, either
        // directly or as options prepared after its scalar path arguments.
        const options = ['compactStringParams', 'bingWindowQuery'].includes(p.expression.text)
        let argument = node
        if (options) {
          argument = p
          if (ts.isSpreadAssignment(p.parent)) argument = p.parent.parent
        }
        const outer = argument.parent
        assert.ok(ts.isCallExpression(outer) && outer === handler.body)
        const method = property(outer.expression, 'client')
        const target = clients.get(method)
        assert.ok(target && outer.arguments.indexOf(argument) >= Object.keys(target.path).length)
      } else {
        assert.ok((ts.isPropertyAccessExpression(p) && p.expression === node)
          || (ts.isVariableDeclaration(p) && p.initializer === node && ts.isObjectBindingPattern(p.name)))
      }
    }
    assert.ok(!ts.isForOfStatement(node) && !ts.isForInStatement(node))
    if (ts.isIdentifier(node)) assert.notEqual(node.text, 'eval')
    if (node.name && ts.isIdentifier(node.name) && protectedNames.has(node.name.text) &&
        (ts.isParameterDeclaration(node) || ts.isBindingElement(node) || ts.isVariableDeclaration(node)
          || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node))) {
      const id = name(node.name)
      if (id === 'agentNotification') assert.ok(ts.isVariableDeclaration(node) && (node.parent.flags & ts.NodeFlags.Const))
      else assert.equal(locals.get(id)?.binding, node, 'Shadowed ' + id)
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
        && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      // Only the traffic reader builds an options record imperatively.
      assert.equal(tool, 'canonry_traffic_events')
      property(node.left, 'params')
    }
    assert.ok(!ts.isPostfixUnaryExpression(node) && !ts.isDeleteExpression(node))
    if (ts.isPrefixUnaryExpression(node)) assert.equal(node.operator, ts.SyntaxKind.ExclamationToken)
    node.forEachChild(visit)
  }
  visit(handler.body)
  return used
}

export function verifyMcp(clients) {
  const registered = new Map(canonryMcpTools.map(t => [t.name, t]))
  assert.equal(registered.size, canonryMcpTools.length)
  const checked = new Map()
  const skipped = new Set()
  for (const { tree, rule } of proofSources(files)) {
    const imports = tree.statements.filter(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === './tool-definition.js')
    assert.ok(imports.some(s => !s.importClause.isTypeOnly && s.importClause.namedBindings.elements
      .some(b => !b.propertyName && !b.isTypeOnly && b.name.text === 'defineTool')))
    function visit(node) {
      if (ts.isIdentifier(node) && node.text === 'defineTool' && !ts.isImportSpecifier(node.parent)) {
        const [entry] = call(node.parent, 'defineTool', 1)
        assert.ok(ts.isObjectLiteralExpression(entry))
        const fields = new Map()
        for (const p of entry.properties) {
          if (ts.isSpreadAssignment(p)) {
            for (const key of ['handler', 'openApiOperations']) assert.ok(!fields.has(key), p.getText() + key)
            continue
          }
          assert.ok(ts.isPropertyAssignment(p) && !fields.has(name(p.name)), p.getText().slice(0, 60))
          fields.set(name(p.name), p.initializer)
        }
        assert.ok(ts.isStringLiteral(fields.get('name')))
        const tool = fields.get('name').text
        assert.ok(!checked.has(tool) && !skipped.has(tool), tool)
        const handler = fields.get('handler')
        if (indirect.has(tool)) {
          const target = indirect.get(tool)
          let matches = 0
          function find(n) {
            if (ts.isIdentifier(n) && n.text === target) matches++
            n.forEachChild(find)
          }
          find(handler)
          assert.equal(matches, 1, tool)
          skipped.add(tool)
          return
        }
        try {
          assert.ok(ts.isArrowFunction(handler))
          const ops = fields.get('openApiOperations')
          assert.ok(ts.isArrayLiteralExpression(ops) && ops.elements.length)
          const expected = new Set(ops.elements.map(n => {
            assert.ok(ts.isStringLiteral(n))
            return n.text
          }))
          assert.equal(expected.size, ops.elements.length)
          assert.deepEqual(registered.get(tool)?.openApiOperations, [...expected])
          // Simple-mode gating consults active plans. They are never returned
          // as a visibility response schema to the agent.
          if (tool === 'canonry_visibility_report') expected.add('GET /api/v1/projects/{name}/measurement-plan/versions')
          assert.deepEqual(calls(handler, tool, clients), expected)
          checked.set(tool, { file: rule.file, start: handler.getStart(tree) })
        } catch (error) {
          throw new Error('MCP dispatch: ' + tool, { cause: error })
        }
      }
      node.forEachChild(visit)
    }
    visit(tree)
  }
  assert.deepEqual(skipped, new Set(indirect.keys()))
  for (const tool of pathOnly) assert.ok(checked.has(tool), tool)
  for (const tool of registered.values()) {
    if (tool.deprecatedAliasOf) {
      const canonical = registered.get(tool.deprecatedAliasOf)
      assert.ok(canonical && !canonical.deprecatedAliasOf)
      assert.equal(tool.handler, canonical.handler, tool.name)
      assert.equal(tool.inputSchema, canonical.inputSchema, tool.name)
      assert.deepEqual(tool.openApiOperations, canonical.openApiOperations, tool.name)
    } else assert.ok(checked.has(tool.name) || skipped.has(tool.name), tool.name)
  }
  assert.ok(checked.size)
  return checked
}
