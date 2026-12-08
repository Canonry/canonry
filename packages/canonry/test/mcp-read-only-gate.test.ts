import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { EMBED_QUERIES_WRITE_SCOPE, readOnlyKeyMaySend } from '@canonry/canonry-contracts'
import { apiKeys, createClient, migrate, projects } from '@canonry/canonry-db'
import { apiRoutes, hashApiKey } from '@canonry/canonry-api-routes'
import { registerAgentRoutes } from '../src/agent/agent-routes.js'
import { SessionRegistry } from '../src/agent/session-registry.js'
import type { ApiClient } from '../src/client.js'
import type { CanonryConfig } from '../src/config.js'
import { canonryMcpTools } from '../src/mcp/tool-registry.js'
import { getCanonryMcpTools } from '../src/mcp/server.js'

// The MCP catalog for a read-only key is built with `readOnlyKeyMaySend`, so
// that rule must match the server's read-only gate. Every write-method
// operation an MCP tool sends goes to a real server with a `['read']` key:
// the gate must refuse it exactly when the rule says a read-only key may not
// send it. A tool listed for a read-only key then never meets that refusal.
//
// Gates a route applies on its own (administrator surfaces, paid and live
// reads that need a named grant) are outside that rule, so docs/mcp.md names
// the tools a read-only catalog keeps that such a gate refuses. The last two
// tests hold that list, and the narrow-key note beside it, to the server.

const READ_ONLY_REFUSAL = 'This API key is read-only and cannot perform write operations.'
const TOKEN = 'cnry_mcp_read_only_gate'
const NARROW_TOKEN = 'cnry_mcp_narrow_write_gate'
const NARROW_SCOPES = ['read', 'research.run']
const EMBED_TOKEN = 'cnry_mcp_embed_query_gate'
const EMBED_SCOPES = ['read', EMBED_QUERIES_WRITE_SCOPE]
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)), '..', '..')

/** The tools docs/mcp.md names as listed for a read-only key yet refused by their own route. */
function documentedRouteRefusals(): { listed: string[]; storedOnly: string[] } {
  const docs = fs.readFileSync(path.join(repoRoot, 'docs', 'mcp.md'), 'utf8')
  const start = docs.indexOf('With an install-wide key that holds only `read`, these tools stay listed')
  const storedStart = docs.indexOf('The `stored-only` catalog for such a key lists', start)
  expect(start, 'route-gate paragraph in docs/mcp.md').toBeGreaterThan(-1)
  expect(storedStart, 'stored-only sentence in docs/mcp.md').toBeGreaterThan(start)
  const names = (text: string) => [...new Set([...text.matchAll(/`(canonry_[a-z0-9_]+)`/g)].map(match => match[1]!))].sort()
  return {
    listed: names(docs.slice(start, storedStart)),
    storedOnly: names(docs.slice(storedStart, docs.indexOf('\n', storedStart))),
  }
}

describe('read-only MCP catalog and the server read-only gate', () => {
  let app: ReturnType<typeof Fastify>
  let dir: string

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-mcp-read-only-gate-'))
    const db = createClient(path.join(dir, 'test.db'))
    migrate(db)
    const now = new Date().toISOString()
    db.insert(apiKeys).values({ id: crypto.randomUUID(), name: 'reader', keyHash: hashApiKey(TOKEN), keyPrefix: TOKEN.slice(0, 9), scopes: ['read'], createdAt: now }).run()
    db.insert(apiKeys).values({ id: crypto.randomUUID(), name: 'narrow', keyHash: hashApiKey(NARROW_TOKEN), keyPrefix: NARROW_TOKEN.slice(0, 9), scopes: NARROW_SCOPES, createdAt: now }).run()
    const projectId = crypto.randomUUID()
    db.insert(projects).values({ id: projectId, name: 'demo', displayName: 'Demo', canonicalDomain: 'demo.example', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
    // An embedded dashboard's query key, bound to its one project as the server requires.
    db.insert(apiKeys).values({ id: crypto.randomUUID(), name: 'embed', keyHash: hashApiKey(EMBED_TOKEN), keyPrefix: EMBED_TOKEN.slice(0, 9), scopes: EMBED_SCOPES, projectId, createdAt: now }).run()
    app = Fastify()
    // The built-in agent's routes, mounted where the canonry server mounts
    // them: inside the authenticated scope, behind the same gates.
    const config = { apiUrl: 'http://localhost:4100', database: ':memory:', apiKey: 'cnry_test', providers: {} } as unknown as CanonryConfig
    const sessionRegistry = new SessionRegistry({ db, client: {} as unknown as ApiClient, config })
    await app.register(apiRoutes, {
      db,
      googleStateSecret: 'test-only-google-state-secret-32b',
      registerAuthenticatedRoutes: scope => registerAgentRoutes(scope, { db, sessionRegistry }),
    })
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  function send(operation: string, token: string) {
    const separator = operation.indexOf(' ')
    const method = operation.slice(0, separator) as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
    const template = operation.slice(separator + 1)
    expect(app.hasRoute({ method, url: template.replace(/\{([^}]+)\}/g, ':$1') }), operation).toBe(true)
    return app.inject({
      method,
      url: template.replace(/\{name\}/g, 'demo').replace(/\{[^}]+\}/g, 'x'),
      headers: { authorization: `Bearer ${token}` },
      ...(method === 'GET' ? {} : { payload: {} }),
    })
  }

  it('refuses a read-only key exactly the write-method operations the catalog rule refuses', async () => {
    const operations = [...new Set(canonryMcpTools.flatMap(tool => tool.openApiOperations))]
      .filter(operation => WRITE_METHODS.has(operation.slice(0, operation.indexOf(' '))))
      .sort()
    const mismatches: string[] = []
    for (const operation of operations) {
      const response = await send(operation, TOKEN)
      const refusedByGate = response.statusCode === 403 && response.body.includes(READ_ONLY_REFUSAL)
      if (refusedByGate === readOnlyKeyMaySend(operation)) mismatches.push(`${operation}: ${response.statusCode}`)
    }
    expect(operations.length).toBeGreaterThan(50)
    expect(mismatches).toEqual([])
  })

  it('lists for a read-only key only tools whose every operation passes the gate', () => {
    for (const tool of getCanonryMcpTools('read-only')) {
      expect(tool.openApiOperations.filter(operation => !readOnlyKeyMaySend(operation)), tool.name).toEqual([])
    }
  })

  it('names in docs/mcp.md exactly the listed tools whose own route refuses a read key', async () => {
    const refused: string[] = []
    for (const tool of getCanonryMcpTools('read-only', undefined, ['read'])) {
      for (const operation of tool.openApiOperations) {
        const response = await send(operation, TOKEN)
        expect(response.body, `${tool.name}: ${operation}`).not.toContain(READ_ONLY_REFUSAL)
        if (response.statusCode === 403) {
          refused.push(tool.name)
          break
        }
      }
    }
    const storedOnly = new Set(getCanonryMcpTools('stored-only', undefined, ['read']).map(tool => tool.name))
    const documented = documentedRouteRefusals()
    const sorted = [...refused].sort()
    expect(sorted).toEqual(documented.listed)
    expect(sorted.filter(name => storedOnly.has(name))).toEqual(documented.storedOnly)
  })

  it('lists every read tool for a narrow write key, so it keeps the four previews the server refuses it', async () => {
    const previews = ['canonry_apply_config_preview', 'canonry_competitors_change_preview', 'canonry_queries_replace_preview', 'canonry_query_tracking_preview']
    for (const [token, scopes] of [[NARROW_TOKEN, NARROW_SCOPES], [EMBED_TOKEN, EMBED_SCOPES]] as const) {
      const listed = new Map(getCanonryMcpTools('all', undefined, scopes).map(tool => [tool.name, tool]))
      for (const name of previews) {
        const tool = listed.get(name)
        expect(tool?.access, `${scopes.join(',')}: ${name}`).toBe('read')
        for (const operation of tool!.openApiOperations) {
          const response = await send(operation, token)
          expect(response.statusCode, `${scopes.join(',')}: ${operation}`).toBe(403)
          const message = response.json().error.message
          if (token === EMBED_TOKEN && name === 'canonry_query_tracking_preview') {
            // This route declares the embed grant, so that key passes the
            // narrow-credential gate and meets the route's own check, which
            // admits it only from an embedded dashboard.
            expect(message, operation).toMatch(/dashboard query limit/)
          } else {
            // The narrow-credential gate, not the read-only one or a handler's own check.
            expect(message, `${scopes.join(',')}: ${operation}`).toMatch(/^This credential /)
          }
        }
      }
    }
  })
})
