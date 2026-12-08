import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ApiClient } from '../src/client.js'
import { createCanonryMcpServer } from '../src/mcp/server.js'

const preview = { status: 'ready', projectName: 'shop', templateBinding: 'unverified' }
const applied = { ...preview, status: 'applied' }
const disconnected = { status: 'not_connected', connected: false, projectName: 'shop' }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(close => close()))
  vi.unstubAllGlobals()
})

async function connect(scope: 'all' | 'read-only' | 'stored-only', credentialScopes?: readonly string[]) {
  const requests: Request[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    requests.push(request)
    if (new URL(request.url).pathname.endsWith('/webflow/onboard')) {
      return Response.json(request.method === 'POST' ? applied : preview)
    }
    return request.method === 'DELETE'
      ? new Response(null, { status: 204 })
      : Response.json(disconnected)
  }))
  const server = createCanonryMcpServer({
    scope, credentialScopes,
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

it('uses GET for a Webflow plan and POST with explicit apply for a mapping write', async () => {
  const { client, requests } = await connect('all')
  const args = { project: 'shop', collection: 'posts', map: [
    { field: 'body', slug: 'main-body' }, { field: 'seoTitle', slug: 'meta-title' },
  ] }
  expect((await client.callTool({ name: 'canonry_webflow_onboard', arguments: args })).structuredContent).toEqual(preview)
  expect((await client.callTool({ name: 'canonry_webflow_onboard_apply', arguments: args })).structuredContent).toEqual(applied)
  expect(requests).toHaveLength(2)
  expect(requests[0]?.method).toBe('GET')
  const planUrl = new URL(requests[0]!.url)
  expect(planUrl.pathname).toBe('/canonry/api/v1/projects/shop/webflow/onboard')
  expect(planUrl.searchParams.get('collection')).toBe('posts')
  expect(planUrl.searchParams.getAll('map')).toEqual(['body=main-body', 'seoTitle=meta-title'])
  expect(requests[1]?.method).toBe('POST')
  expect(await requests[1]?.json()).toEqual({ apply: true, collection: 'posts', map: args.map })
})

it('refuses Webflow disconnect in read-only MCP without an API call', async () => {
  const { client, requests } = await connect('read-only')
  await expect(client.callTool({ name: 'canonry_webflow_disconnect', arguments: { project: 'shop' } }))
    .rejects.toMatchObject({ code: -32602, message: 'Tool canonry_webflow_disconnect not found' })
  await expect(client.callTool({ name: 'canonry_webflow_onboard_apply', arguments: { project: 'shop' } }))
    .rejects.toMatchObject({ code: -32602, message: 'Tool canonry_webflow_onboard_apply not found' })
  expect(requests).toEqual([])
})

it('refuses live Webflow status in stored-only MCP without an API call', async () => {
  const { client, requests } = await connect('stored-only')
  await expect(client.callTool({ name: 'canonry_webflow_status', arguments: { project: 'shop' } }))
    .rejects.toMatchObject({ code: -32602, message: 'Tool canonry_webflow_status not found' })
  await expect(client.callTool({ name: 'canonry_webflow_onboard', arguments: { project: 'shop' } }))
    .rejects.toMatchObject({ code: -32602, message: 'Tool canonry_webflow_onboard not found' })
  expect(requests).toEqual([])
})

it.each([
  { grant: 'read', allowed: [], denied: ['status', 'page_meta_preview', 'sync', 'publish_item', 'upload_asset'] },
  { grant: 'webflow.read-live', allowed: ['status'], denied: ['page_meta_preview', 'sync', 'publish_item', 'upload_asset'] },
  { grant: 'webflow.write', allowed: ['status', 'page_meta_preview', 'upload_asset'], denied: ['sync', 'publish_item'] },
  { grant: 'webflow.sync', allowed: ['sync'], denied: ['status', 'page_meta_preview', 'publish_item', 'upload_asset'] },
  { grant: 'webflow.publish', allowed: ['publish_item'], denied: ['status', 'page_meta_preview', 'sync', 'upload_asset'] },
  { grant: 'write', allowed: [], denied: ['status', 'page_meta_preview', 'sync', 'publish_item', 'upload_asset'] },
])('advertises callable Webflow tools to a $grant key', async ({ grant, allowed, denied }) => {
  const { client, requests } = await connect('all', [grant])
  if (grant !== 'write') await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'ads' } })
  const names = (await client.listTools()).tools.map(tool => tool.name)
  expect(names).toContain('canonry_webflow_seo_context')
  for (const operation of allowed) expect(names).toContain('canonry_webflow_' + operation)
  for (const operation of denied) {
    const name = 'canonry_webflow_' + operation
    expect(names).not.toContain(name)
    await expect(client.callTool({ name, arguments: { project: 'shop' } })).rejects.toMatchObject({ code: -32602 })
  }
  expect(names).not.toContain('canonry_ads_ad_pause')
  expect(requests).toEqual([])
})
