import { mockApiClient } from './helpers/mock-api-client.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/client'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, projects, queries, runs, createClient } from '@canonry/canonry-db'
import { ANSWERABILITY_ADVANCED_AI_READS, ANSWERABILITY_NEXT_STEPS, ANSWERABILITY_SIGNAL_CATALOG, apiRoutes, hashApiKey } from '@canonry/canonry-api-routes'
import { answerabilityDtoSchema, answerabilitySignalSchema } from '@canonry/canonry-contracts'
import { ApiClient } from '../src/client.js'
import { createCanonryMcpServer } from '../src/mcp/server.js'
import { canonryMcpTools } from '../src/mcp/tool-registry.js'
import { OPERATOR_CLI_COMMANDS } from '../src/cli-commands/operator.js'
import { dispatchRegisteredCommand } from '../src/cli-dispatch.js'

let api: ApiClient
mockApiClient(() => api)

describe('answerability HTTP, CLI and MCP parity', () => {
  let db: ReturnType<typeof createClient>
  let app: ReturnType<typeof Fastify>
  const token = 'cnry_answerability_fixture_only'
  const input = { from: '2026-11-01', to: '2026-11-29', signals: ['ai-answers', 'search-console'] as const }
  const path = `/canonry/api/v1/projects/example/answerability?from=${input.from}&to=${input.to}&signals=${input.signals.join(',')}`

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-29T12:00:00.000Z'))
    db = createTestDatabase();
    const date = '2026-10-01T00:00:00.000Z'
    for (const name of ['example', 'other']) db.insert(projects).values({ id: name, name, displayName: name, canonicalDomain: `${name}.com`, country: 'US', language: 'en', createdAt: date, updatedAt: date }).run()
    db.insert(apiKeys).values({ id: 'reader', name: 'Scoped reader', keyHash: hashApiKey(token), keyPrefix: token.slice(0, 9), scopes: ['read'], projectId: 'example', createdAt: date }).run()
    db.insert(queries).values({ id: 'q1', projectId: 'example', query: 'best roofer', createdAt: date }).run()
    db.insert(runs).values({ id: 'check-1', projectId: 'example', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: '2026-11-27T10:00:00.000Z', finishedAt: '2026-11-27T10:30:00.000Z' }).run()
    app = Fastify(); await app.register(apiRoutes, { db, routePrefix: '/canonry/api/v1' }); await app.ready()
    vi.stubGlobal('fetch', vi.fn(async (request: RequestInfo | URL, init?: RequestInit) => {
      const req = request instanceof Request ? request : new Request(request, init)
      const url = new URL(req.url)
      const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}`, headers: Object.fromEntries(req.headers.entries()) })
      return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } })
    }))
    api = new ApiClient('https://fixture.invalid/canonry', token, { skipProbe: true })
  })
  afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); await app.close(); db.$client.close() })

  it('returns the same read through HTTP, CLI JSON and a real MCP tools/call, and refuses another project', async () => {
    const http = await app.inject({ method: 'GET', url: path, headers: { authorization: `Bearer ${token}` } })
    expect(http.statusCode).toBe(200)
    const expected = answerabilityDtoSchema.parse(http.json())
    expect(expected.signals.map(item => item.signal)).toEqual(['ai-answers', 'search-console'])
    expect(expected.signals[0]).toMatchObject({ state: 'ready', stored: { checks: 1, from: '2026-11-27', to: '2026-11-27' }, period: { coverage: 'full', checks: 1 } })

    const command = OPERATOR_CLI_COMMANDS.find(spec => spec.path.join(' ') === 'answerability')
    expect(command).toBeDefined()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await command!.run({ positionals: ['example'], values: { from: input.from, to: input.to, signal: [...input.signals] }, format: 'json', dryRun: false })
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual(expected)

    const server = createCanonryMcpServer({ eager: true, scope: 'read-only', clientFactory: () => api })
    const client = new Client({ name: 'answerability-smoke', version: '1' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(serverTransport); await client.connect(clientTransport)
      const result = await client.callTool({ name: 'canonry_answerability', arguments: { project: 'example', from: input.from, to: input.to, signals: [...input.signals] } })
      expect(result.isError).not.toBe(true)
      expect(result.structuredContent).toEqual(expected)
      const denied = await client.callTool({ name: 'canonry_answerability', arguments: { project: 'other' } })
      expect(denied.isError).toBe(true)
      expect(JSON.stringify(denied)).not.toContain('notCovered')
    } finally { await client.close(); await server.close() }
  })

  it('prints each signal with its state, stored dates and next step, and refuses half a period', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(await dispatchRegisteredCommand(['answerability', 'example', '--signal', 'ai-answers', '--signal', 'agent-readiness'], 'text', OPERATOR_CLI_COMMANDS)).toBe(true)
    const stdout = log.mock.calls.map(call => String(call[0])).join('\n')
    expect(stdout).toContain('Answerability: example\n  Ready: 1 · Stale: 0 · Failing: 0 · Empty: 1 · Not set up: 0')
    expect(stdout).toContain('\n  AI answers (mentions and citations): ready\n')
    expect(stdout).toContain('\n    Stored: 1 check, 2026-11-27\n')
    expect(stdout).toContain('\n  Agent Readiness audits: empty\n')
    expect(stdout).toContain('\n    Next: Run a scan (canonry_agent_readiness_run, needs approval).\n')
    await expect(dispatchRegisteredCommand(['answerability', 'example', '--from', '2026-11-01'], 'text', OPERATOR_CLI_COMMANDS)).rejects.toMatchObject({ code: 'CLI_USAGE_ERROR' })
  })
})

describe('answerability guidance names only real MCP tools', () => {
  const registered = new Set(canonryMcpTools.filter(tool => tool.deprecatedAliasOf === undefined).map(tool => tool.name))
  const named = (text: string) => text.match(/canonry_[a-z_]+/g) ?? []

  it('every readWith tool and every tool a next step or caveat names is a canonical MCP tool', () => {
    const texts: string[] = [...ANSWERABILITY_ADVANCED_AI_READS]
    for (const signal of answerabilitySignalSchema.options) {
      const spec = ANSWERABILITY_SIGNAL_CATALOG[signal]
      texts.push(...spec.readWith, ...spec.caveats)
      const steps = ANSWERABILITY_NEXT_STEPS[signal]
      texts.push(steps.setUp('example'), steps.refresh('example'))
      if ('refreshImported' in steps) texts.push(steps.refreshImported('example'))
      if ('repairSchedule' in steps) texts.push(steps.repairSchedule())
    }
    const tools = texts.flatMap(named)
    expect(tools.length).toBeGreaterThan(40)
    expect(tools.filter(tool => !registered.has(tool))).toEqual([])
  })

  it('reads every signal only with stored-evidence tools', () => {
    const reads = answerabilitySignalSchema.options.flatMap(signal => ANSWERABILITY_SIGNAL_CATALOG[signal].readWith).concat(ANSWERABILITY_ADVANCED_AI_READS)
    const byName = new Map(canonryMcpTools.map(tool => [tool.name, tool]))
    expect(reads.filter(name => byName.get(name)?.access !== 'read')).toEqual([])
  })
})
