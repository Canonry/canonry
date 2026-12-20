// Exhaust the finite HTTP surface. A normalized nonempty segment is either
// a literal or a parameter. Unification decides intersection for all values
// of single-segment parameters, without sampling project names or IDs.
import assert from 'node:assert/strict'
import { document } from './document.mjs'
import * as sdk from '../../packages/api-client-generated/src/generated/sdk.gen.ts'
import { verifyClient } from './client.mjs'
import { cacheBindings } from './sdk-cache.mjs'
import { webBindings } from './web-client.mjs'
import { verifyMcp } from './mcp.mjs'
import {
  LIVE_READ_OPERATIONS, READ_SEMANTIC_OPERATIONS, STORED_READ_OPERATIONS, WRITE_OPERATIONS,
  matchOperationTemplate, operationAccess, readOnlyKeyMaySend,
} from '../../packages/contracts/src/operation-access.ts'

function parse(path) {
  assert.match(path, /^\/(?:[\w.-]+|\{\w+\})(?:\/(?:[\w.-]+|\{\w+\}))*$/)
  const parts = path.slice(1).split('/')
  const params = parts.filter(part => part.startsWith('{')).map(part => part.slice(1, -1))
  assert.equal(new Set(params).size, params.length, path)
  return { parts, params }
}

function intersect(left, right) {
  return left.length === right.length && left.every((x, i) =>
    x === right[i] || x.startsWith('{') || right[i].startsWith('{'))
}

function labels() {
  const entries = new Map()
  for (const [group, access] of [
    [LIVE_READ_OPERATIONS, 'live'], [WRITE_OPERATIONS, 'write'],
    [READ_SEMANTIC_OPERATIONS, 'stored'], [STORED_READ_OPERATIONS, 'stored'],
  ]) {
    for (const key of group) {
      assert.ok(!entries.has(key), 'Ambiguous access ' + key)
      entries.set(key, access)
    }
  }
  return entries
}

export function verifyCatalog() {
  const classes = labels()
  const operations = new Map()
  const methods = new Map()
  const ids = new Set()
  const { paths } = document
  for (const [path, routes] of Object.entries(paths)) {
    const { parts, params } = parse(path)
    for (const [verb, route] of Object.entries(routes)) {
      const method = verb.toUpperCase()
      const key = method + ' ' + path
      const access = classes.get(key) ?? 'write'
      if (method === 'GET') assert.ok(classes.has(key), 'Unclassified read ' + key)
      assert.equal(route['x-canonry-access'], access, key)
      const preview = READ_SEMANTIC_OPERATIONS.has(key)
      if (preview) assert.equal(method, 'POST', key)
      const allowed = method === 'GET' || method === 'HEAD' || preview
      assert.equal(readOnlyKeyMaySend(verb + ' ' + path), allowed, key)
      const pathParams = (route.parameters ?? []).filter(param => param.in === 'path')
      assert.ok(pathParams.every(param => param.required), key)
      assert.deepEqual(pathParams.map(param => param.name).sort(), [...params].sort(), key)
      const id = route.operationId
      assert.ok(id && !ids.has(id), key)
      ids.add(id)
      if (!route.responses[200]?.content?.['text/event-stream']) {
        // Supply the transport at the SDK boundary. Only capture the method
        // and route template, without credentials, a server or network I/O.
        const client = { [verb]: options => options.url }
        assert.equal(sdk[id]({ client }), path, key)
        methods.set(id, key)
      }
      operations.set(key, { method, parts, access, allowed })
    }
  }
  assert.deepEqual(new Set(methods.keys()), new Set(Object.keys(sdk)), 'Generated SDK surface')
  // The legacy session endpoint is outside the published OpenAPI surface.
  for (const key of classes.keys()) assert.ok(operations.has(key) || key === 'GET /api/v1/session', key)

  for (const [key, { method, parts, access, allowed }] of operations) {
    // Unlisted write routes also participate. No match may change classification
    // because a literal such as "summary" is also a valid parameter.
    for (const [other, op] of operations) {
      if (other >= key || method !== op.method || !intersect(parts, op.parts)) continue
      assert.equal(op.access, access, key + ' overlaps ' + other)
      assert.equal(op.allowed, allowed, key + ' overlaps ' + other)
    }
    const path = parts.map(part => part.startsWith('{') ? ':param' : part).join('/')
    const normalized = matchOperationTemplate(method, '/canonry/' + path)
    assert.equal(operationAccess(method, normalized.slice(method.length + 1)), access, key)
    assert.equal(readOnlyKeyMaySend(normalized), allowed, key)
  }
  console.log(`[prove] Checked ${operations.size} HTTP operations and ${methods.size} SDK bindings`)
  const cache = cacheBindings(methods)
  console.log(`[prove] Checked ${cache.length} generated query and mutation bindings`)
  const { clients, callbacks } = verifyClient(methods)
  const web = webBindings(methods)
  console.log(`[prove] Checked ${callbacks.length} client payload bindings and ${web.length} dashboard bindings`)
  const handlers = verifyMcp(clients)
  console.log(`[prove] Checked path bindings for ${clients.size} client methods and ${handlers.size} MCP handlers`)
}
