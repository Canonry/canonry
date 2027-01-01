import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildOpenApiDocument } from '../../api-routes/src/openapi.js'
import { ApiClient } from '../src/client.js'
import { createCanonryMcpServerWithCatalog } from '../src/mcp/server.js'
import { prepareCliReadFixture } from './cli-read-fixture.js'
import { invokeCli } from './cli-test-utils.js'

const previewToken = 'ab'.repeat(32)
const expectedRevision = 'cd'.repeat(32)
const expectedMainDomain = 'https://Example.org/'
const propertyId = '9734521'
const project = 'demo'

describe('reviewed dashboard actions through CLI and MCP', () => {
  let cleanup = () => {}
  beforeEach(() => { cleanup = prepareCliReadFixture() })
  afterEach(() => { vi.restoreAllMocks(); cleanup() })

  it.each([
    {
      cli: ['run', project, '--preview-token', previewToken],
      name: 'canonry_run_trigger', args: { request: { previewToken } },
      method: 'POST', path: 'runs', body: { previewToken },
      response: { id: 'manual', kind: 'answer-visibility', status: 'queued' },
    },
    {
      cli: ['agent-readiness', 'run', project, '--expected-main-domain', expectedMainDomain],
      name: 'canonry_agent_readiness_run', args: { expectedMainDomain },
      method: 'POST', path: 'agent-readiness/runs', body: { expectedMainDomain },
      response: { runId: 'audit', status: 'queued' },
    },
    {
      cli: ['ga', 'connect', project, '--property-id', propertyId, '--expected-revision', expectedRevision],
      name: 'canonry_ga_connect', args: { propertyId, expectedRevision },
      method: 'POST', path: 'ga/connect', body: { propertyId, expectedRevision },
      response: { connected: true, authMethod: 'oauth', propertyId },
    },
    {
      cli: ['ga', 'disconnect', project, '--expected-revision', expectedRevision],
      name: 'canonry_ga_disconnect', args: { confirm: true, expectedRevision },
      method: 'DELETE', path: 'ga/disconnect?expectedRevision=' + expectedRevision,
    },
    {
      cli: ['web-analytics', 'status', project, '--include-conflicts'],
      name: 'canonry_web_analytics_status', args: { includeConflicts: true },
      method: 'GET', path: 'web-analytics/status?includeConflicts=true', response: { connections: [] },
    },
  ])('preserves reviewed values on $name', async action => {
    const requests: Request[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (request.url.endsWith('/openapi.json')) return Response.json(buildOpenApiDocument({ routePrefix: '/prefix/api/v1' }))
      if (request.url.endsWith('/ga/status')) return Response.json({ connected: true, revision: expectedRevision })
      requests.push(request)
      return action.response ? Response.json(action.response) : new Response(null, { status: 204 })
    })
    const cli = await invokeCli([...action.cli, '--format', 'json'])
    expect(cli.exitCode, cli.stderr).toBeUndefined()
    expect(requests).toHaveLength(1)
    const api = new ApiClient('https://canonry.test/prefix', 'cnry_review', { skipProbe: true })
    const { server } = createCanonryMcpServerWithCatalog({ clientFactory: () => api, eager: true })
    const mcp = new Client({ name: 'reviewed-actions', version: '1' }, { capabilities: {} })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(serverTransport)
      await mcp.connect(clientTransport)
      const result = await mcp.callTool({ name: action.name, arguments: { project, ...action.args } })
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
    } finally {
      await mcp.close()
      await server.close()
    }
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      expect(request.method).toBe(action.method)
      expect(request.url).toBe('https://canonry.test/prefix/api/v1/projects/demo/' + action.path)
      if (action.body) expect(await request.json()).toMatchObject(action.body)
    }
  })

  it('does not start a check or a scan on a server that would strip the precondition', async () => {
    const methods: string[] = []
    vi.stubGlobal('fetch', (request: Request) => {
      methods.push(request.method)
      return Response.json({ paths: {} })
    })
    const api = new ApiClient('https://canonry.test/prefix', 'cnry_review', { skipProbe: true })
    await expect(api.triggerRun(project, { previewToken })).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' })
    await expect(api.triggerSiteAudit(project, { expectedMainDomain })).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' })
    expect(methods).toEqual(['GET', 'GET'])
  })

  it('refuses guarded GA4 writes on servers that would discard the revision', async () => {
    const fetch = vi.fn(() => Response.json({ connected: true, propertyId }))
    vi.stubGlobal('fetch', fetch)
    const api = new ApiClient('https://canonry.test/prefix', 'cnry_review', { skipProbe: true })
    await expect(api.gaDisconnect(project, expectedRevision)).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' })
    await expect(api.gaConnect(project, { propertyId, expectedRevision })).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
