import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ApiClient } from '../src/client.js'
import { createCanonryMcpServer } from '../src/mcp/server.js'

const disconnected = { status: 'not_connected', connected: false, projectName: 'shop' }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(close => close()))
  vi.unstubAllGlobals()
})

async function connect(scope: 'all' | 'read-only' | 'stored-only') {
  const requests: Request[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    requests.push(request)
    return request.method === 'DELETE'
      ? new Response(null, { status: 204 })
      : Response.json(disconnected)
  }))
  const server = createCanonryMcpServer({
    scope,
    clientFactory: () => new ApiClient('https://canonry.test/canonry', 'cnry_fixture', { skipProbe: true }),
  })
  const client = new Client({ name: 'webflow-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  cleanups.push(async () => { await client.close(); await server.close() })
  await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'webflow' } })
  return { client, requests }
}

it('loads credential-free Webflow reads and disconnect through the public API', async () => {
  const { client, requests } = await connect('all')
  const args = { project: 'shop' }
  expect((await client.listTools()).tools.some(tool => tool.name === 'canonry_webflow_connect')).toBe(false)
  expect((await client.callTool({ name: 'canonry_webflow_status', arguments: args })).structuredContent).toEqual(disconnected)
  expect((await client.callTool({ name: 'canonry_webflow_disconnect', arguments: args })).structuredContent)
    .toEqual({ project: 'shop', disconnected: true })
  expect(requests.map(request => [request.method, new URL(request.url).pathname])).toEqual([
    ['GET', '/canonry/api/v1/projects/shop/webflow/status'],
    ['DELETE', '/canonry/api/v1/projects/shop/webflow/disconnect'],
  ])
})

it('refuses Webflow disconnect in read-only MCP without an API call', async () => {
  const { client, requests } = await connect('read-only')
  await expect(client.callTool({ name: 'canonry_webflow_disconnect', arguments: { project: 'shop' } }))
    .rejects.toMatchObject({ code: -32602, message: 'Tool canonry_webflow_disconnect not found' })
  expect(requests).toEqual([])
})

it('refuses live Webflow status in stored-only MCP without an API call', async () => {
  const { client, requests } = await connect('stored-only')
  await expect(client.callTool({ name: 'canonry_webflow_status', arguments: { project: 'shop' } }))
    .rejects.toMatchObject({ code: -32602, message: 'Tool canonry_webflow_status not found' })
  expect(requests).toEqual([])
})
