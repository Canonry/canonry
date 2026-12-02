import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readOnlyKeyMaySend } from '@canonry/canonry-contracts'
import { apiKeys, createClient, migrate, projects } from '@canonry/canonry-db'
import { apiRoutes, hashApiKey } from '@canonry/canonry-api-routes'
import { canonryMcpTools } from '../src/mcp/tool-registry.js'
import { getCanonryMcpTools } from '../src/mcp/server.js'

// The MCP catalog for a read-only key is built with `readOnlyKeyMaySend`, so
// that rule must match the server's read-only gate. Every write-method
// operation an MCP tool sends goes to a real server with a `['read']` key:
// the gate must refuse it exactly when the rule says a read-only key may not
// send it. A tool listed for a read-only key then never meets that refusal.

const READ_ONLY_REFUSAL = 'This API key is read-only and cannot perform write operations.'
const TOKEN = 'cnry_mcp_read_only_gate'
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

describe('read-only MCP catalog and the server read-only gate', () => {
  let app: ReturnType<typeof Fastify>
  let dir: string

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-mcp-read-only-gate-'))
    const db = createClient(path.join(dir, 'test.db'))
    migrate(db)
    const now = new Date().toISOString()
    db.insert(apiKeys).values({ id: crypto.randomUUID(), name: 'reader', keyHash: hashApiKey(TOKEN), keyPrefix: TOKEN.slice(0, 9), scopes: ['read'], createdAt: now }).run()
    db.insert(projects).values({ id: crypto.randomUUID(), name: 'demo', displayName: 'Demo', canonicalDomain: 'demo.example', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
    app = Fastify()
    await app.register(apiRoutes, { db, googleStateSecret: 'test-only-google-state-secret-32b' })
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('refuses a read-only key exactly the write-method operations the catalog rule refuses', async () => {
    const operations = [...new Set(canonryMcpTools.flatMap(tool => tool.openApiOperations))]
      .filter(operation => WRITE_METHODS.has(operation.slice(0, operation.indexOf(' '))))
      .sort()
    const mismatches: string[] = []
    const unregistered: string[] = []
    for (const operation of operations) {
      const separator = operation.indexOf(' ')
      const method = operation.slice(0, separator)
      const template = operation.slice(separator + 1)
      if (!app.hasRoute({ method: method as 'POST', url: template.replace(/\{([^}]+)\}/g, ':$1') })) {
        unregistered.push(operation)
        continue
      }
      const url = template.replace(/\{name\}/g, 'demo').replace(/\{[^}]+\}/g, 'x')
      const response = await app.inject({
        method: method as 'POST' | 'PUT' | 'PATCH' | 'DELETE',
        url,
        headers: { authorization: `Bearer ${TOKEN}` },
        payload: {},
      })
      const refusedByGate = response.statusCode === 403 && response.body.includes(READ_ONLY_REFUSAL)
      if (refusedByGate === readOnlyKeyMaySend(operation)) mismatches.push(`${operation}: ${response.statusCode}`)
    }
    expect(operations.length).toBeGreaterThan(50)
    expect(mismatches).toEqual([])
    // The built-in agent's routes are mounted by the canonry server, not by
    // apiRoutes, so this app cannot reach them. Every other operation is checked.
    expect(unregistered).toEqual([
      'DELETE /api/v1/projects/{name}/agent/conversations/{id}',
      'DELETE /api/v1/projects/{name}/agent/memory',
      'DELETE /api/v1/projects/{name}/agent/transcript',
      'POST /api/v1/projects/{name}/agent/conversations',
      'POST /api/v1/projects/{name}/agent/conversations/{id}/resume',
      'PUT /api/v1/projects/{name}/agent/memory',
    ])
  })

  it('lists for a read-only key only tools whose every operation passes the gate', () => {
    for (const tool of getCanonryMcpTools('read-only')) {
      expect(tool.openApiOperations.filter(operation => !readOnlyKeyMaySend(operation)), tool.name).toEqual([])
    }
  })
})
