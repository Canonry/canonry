import { WEBFLOW_PUBLISH_SCOPE } from '@canonry/canonry-contracts'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ApiClient } from '../src/client.js'
import { createCanonryMcpServer } from '../src/mcp/server.js'
import { invokeCli } from './cli-test-utils.js'

let api: ApiClient
vi.mock('../src/client.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client.js')>(),
  createApiClient: () => api,
}))

afterEach(() => vi.unstubAllGlobals())

it('submits the same item release and preserves the two publication outcomes through CLI and MCP', async () => {
  const receipt = { published: true, served: false, url: 'https://example.test/blog/my-post' }
  const requests: Request[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(input instanceof Request ? input : new Request(input, init))
    return Response.json(receipt)
  }))
  api = new ApiClient('https://canonry.test/canonry', 'cnry_release_fixture', { skipProbe: true })

  const project = 'release-project'
  const itemId = 'reviewed-item'
  const localeId = 'cms-french'
  const expectedUpdated = '2026-11-14T12:00:00.000Z'
  const host = 'my-site.webflow.io'
  const cli = await invokeCli([
    'webflow', 'publish-item', project, itemId, '--expected-updated', expectedUpdated,
    '--locale', localeId, '--host', host, '--format', 'json',
  ])
  const server = createCanonryMcpServer({ scope: 'all', clientFactory: () => api, credentialScopes: [WEBFLOW_PUBLISH_SCOPE] })
  const client = new Client({ name: 'webflow-release-parity', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'webflow' } })
    const result = await client.callTool({
      name: 'canonry_webflow_publish_item', arguments: { project, itemId, localeId, expectedUpdated, host },
    })

    expect(cli.exitCode).toBeUndefined()
    expect(JSON.parse(cli.stdout)).toEqual(receipt)
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual(receipt)
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      expect(request.method).toBe('POST')
      expect(new URL(request.url).pathname).toBe('/canonry/api/v1/projects/release-project/webflow/items/reviewed-item/publish')
      await expect(request.json()).resolves.toEqual({ expectedUpdated, localeId, host })
    }
  } finally {
    await client.close()
    await server.close()
  }
})
