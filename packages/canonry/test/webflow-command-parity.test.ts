import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { buildOpenApiDocument } from '../../api-routes/src/openapi.js'
import { REGISTERED_CLI_COMMANDS } from '../src/cli-commands.js'
import { ApiClient } from '../src/client.js'
import { createCanonryMcpServer, getCanonryMcpTools, type CanonryMcpScope } from '../src/mcp/server.js'
import { invokeCli } from './cli-test-utils.js'

let api: ApiClient
vi.mock('../src/client.js', async load => ({
  ...await load<typeof import('../src/client.js')>(),
  createApiClient: () => api,
}))

const project = 'example'
const siteId = '12345678901234567890abcd'
const revision = '2026-12-05T01:02:03.000Z'
const token = 'not-a-real-webflow-key'
const body = '# Review\n\nA test post.'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQb0AAAAASUVORK5CYII='
const paths = buildOpenApiDocument().paths
const prefix = '/api/v1/projects/{name}/webflow/'
let folder: string

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'canonry-webflow-parity-'))
  await Promise.all([
    writeFile(join(folder, 'draft.md'), body),
    writeFile(join(folder, 'image.png'), Buffer.from(png, 'base64')),
  ])
})
afterAll(async () => { if (folder) await rm(folder, { recursive: true, force: true }) })
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

interface ParityCase {
  command: string
  method: 'get' | 'post' | 'patch' | 'delete' | 'put'
  path: string
  tool: string | null
  args?: string[]
  input?: Record<string, unknown>
}

const cases: ParityCase[] = [
  // Credentials enter through CLI stdin/env or the direct REST connect call. MCP must not accept a site token.
  { command: 'connect', method: 'post', path: 'connect', tool: null, args: ['--site-id', siteId, '--token-env', 'WEBFLOW_PARITY_TEST_TOKEN'] },
  ...['status', 'pages', 'collections', 'items', 'assets', 'inventory'].map(command => ({ command, method: 'get' as const, path: command, tool: command })),
  { command: 'page', method: 'get', path: 'pages/{pageId}', tool: 'page', args: ['page-1'], input: { pageId: 'page-1' } },
  { command: 'item', method: 'get', path: 'items/{itemId}', tool: 'item', args: ['item-1'], input: { itemId: 'item-1' } },
  { command: 'onboard', method: 'get', path: 'onboard', tool: 'onboard', args: ['--collection', 'posts'], input: { collection: 'posts' } },
  { command: 'onboard', method: 'post', path: 'onboard', tool: 'onboard_apply', args: ['--collection', 'posts', '--apply'], input: { collection: 'posts' } },
  { command: 'seo-page', method: 'get', path: 'seo-page', tool: 'seo_page', args: ['--url', 'https://example.test/guide'], input: { url: 'https://example.test/guide' } },
  { command: 'sync', method: 'post', path: 'sync', tool: 'sync', args: ['--full'], input: { full: true } },
  { command: 'seo-context', method: 'get', path: 'seo-context', tool: 'seo_context', args: ['--snapshot', 'snap-1'], input: { snapshot: 'snap-1' } },
  { command: 'changes', method: 'get', path: 'changes', tool: 'changes', args: ['--since', 'snap-1'], input: { since: 'snap-1' } },
  { command: 'create-item', method: 'post', path: 'items', tool: 'create_item',
    args: ['--reference', 'ref-1', '--title', 'Review', '--slug', 'review', '--body-file', 'draft.md'],
    input: { reference: 'ref-1', title: 'Review', slug: 'review', body: { format: 'markdown', content: body } } },
  { command: 'update-item', method: 'patch', path: 'items/{itemId}', tool: 'update_item',
    args: ['item-1', '--expected-updated', revision, '--summary', 'Summary'], input: { itemId: 'item-1', expectedUpdated: revision, summary: 'Summary' } },
  { command: 'preview', method: 'get', path: 'items/{itemId}/preview', tool: 'preview', args: ['item-1'], input: { itemId: 'item-1' } },
  { command: 'publish-item', method: 'post', path: 'items/{itemId}/publish', tool: 'publish_item',
    args: ['item-1', '--expected-updated', revision], input: { itemId: 'item-1', expectedUpdated: revision } },
  { command: 'unpublish-item', method: 'post', path: 'items/{itemId}/unpublish', tool: 'unpublish_item', args: ['item-1'], input: { itemId: 'item-1' } },
  { command: 'upload-asset', method: 'post', path: 'assets/upload', tool: 'upload_asset',
    args: ['--file', 'image.png', '--alt', 'Cover'], input: { fileName: 'image.png', dataBase64: png, alt: 'Cover' } },
  { command: 'set-meta', method: 'post', path: 'page-meta/preview', tool: 'page_meta_preview',
    args: ['page-1', '--title', 'Revised', '--dry-run'], input: { pages: [{ page: 'page-1', title: 'Revised' }] } },
  { command: 'set-meta', method: 'post', path: 'page-meta', tool: 'page_meta_set',
    args: ['page-1', '--title', 'Revised'], input: { pages: [{ page: 'page-1', title: 'Revised' }] } },
  { command: 'schema-check', method: 'get', path: 'items/{itemId}/schema-check', tool: 'schema_check', args: ['item-1'], input: { itemId: 'item-1' } },
  { command: 'disconnect', method: 'delete', path: 'disconnect', tool: 'disconnect' },
]

async function withMcp<T>(scope: CanonryMcpScope, action: (client: Client) => Promise<T>) {
  const server = createCanonryMcpServer({ scope, clientFactory: () => api })
  const client = new Client({ name: 'webflow-command-parity', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    return await action(client)
  } finally {
    await client.close()
    await server.close()
  }
}

test('every Webflow CLI command uses a published API operation and its corresponding MCP tool', () => {
  const commands = REGISTERED_CLI_COMMANDS.filter(spec => spec.path[0] === 'webflow' && spec.path.length > 1).map(spec => spec.path[1]!).sort()
  expect(commands).toEqual([...new Set(cases.map(entry => entry.command))].sort())
  const webflowTools = getCanonryMcpTools('all').filter(tool => tool.tier === 'webflow')
  expect(new Set(webflowTools.flatMap(tool => tool.openApiOperations))).toEqual(new Set(
    cases.filter(entry => entry.tool).map(entry => entry.method.toUpperCase() + ' ' + prefix + entry.path),
  ))
  for (const entry of cases) {
    expect(paths[prefix + entry.path]?.[entry.method], entry.command).toBeDefined()
    if (entry.tool) {
      expect(webflowTools.find(tool => tool.name === 'canonry_webflow_' + entry.tool)?.openApiOperations)
        .toContain(entry.method.toUpperCase() + ' ' + prefix + entry.path)
    }
  }
})

test.each(cases)('$command uses $method $path and preserves CLI/MCP output', async entry => {
  const requests: Request[] = []
  const payload = { receipt: entry.method + ' ' + entry.path, rows: [] }
  vi.stubEnv('WEBFLOW_PARITY_TEST_TOKEN', token)
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(input instanceof Request ? input : new Request(input, init))
    return entry.command === 'disconnect' ? new Response(null, { status: 204 }) : Response.json(payload)
  })
  api = new ApiClient('https://canonry.test/prefix', 'fixture-api-key', { skipProbe: true })
  const args = entry.args?.map(value => ['draft.md', 'image.png'].includes(value) ? join(folder, value) : value) ?? []
  const cli = await invokeCli(['webflow', entry.command, project, ...args, '--format', 'json'])
  const receipt = entry.command === 'disconnect' ? { project, disconnected: true } : payload
  expect(cli.exitCode, cli.stderr).toBeUndefined()
  expect(JSON.parse(cli.stdout)).toEqual(receipt)

  if (entry.tool) {
    await withMcp('all', async client => {
      await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'webflow' } })
      const result = await client.callTool({ name: 'canonry_webflow_' + entry.tool, arguments: { project, ...entry.input } })
      expect(result.structuredContent).toEqual(receipt)
    })
  }

  const path = (prefix + entry.path).replace('{name}', project).replace('{pageId}', 'page-1').replace('{itemId}', 'item-1')
  expect(requests.map(request => [request.method, new URL(request.url).pathname])).toEqual(
    Array.from({ length: entry.tool ? 2 : 1 }, () => [entry.method.toUpperCase(), '/prefix' + path]),
  )
  if (entry.tool) {
    const query = (request: Request) => {
      const { searchParams } = new URL(request.url)
      searchParams.sort()
      return searchParams.toString()
    }
    const decode = async (request: Request): Promise<unknown> => {
      const text = await request.text()
      return text ? JSON.parse(text) : null
    }
    expect(query(requests[0]!)).toBe(query(requests[1]!))
    expect(await decode(requests[0]!)).toEqual(await decode(requests[1]!))
  }
})

test('Webflow help leads with saved evidence and keeps live tools out of stored-only sessions', async () => {
  for (const scope of ['read-only', 'stored-only'] as const) {
    await withMcp(scope, async client => {
      const initial = await client.callTool({ name: 'canonry_help', arguments: { intent: 'investigate Webflow SEO' } })
      expect(initial.structuredContent).toMatchObject({ workflow: 'webflow', loadToolkits: ['webflow'] })
      await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'webflow' } })
      const tools = (await client.listTools()).tools.filter(tool => tool.name.startsWith('canonry_webflow_'))
      expect(tools.every(tool => tool.annotations?.readOnlyHint)).toBe(true)
      if (scope === 'stored-only') expect(tools.map(tool => tool.name).sort()).toEqual([
        'canonry_webflow_changes', 'canonry_webflow_seo_context',
      ])
      const loaded = await client.callTool({ name: 'canonry_help', arguments: { intent: 'integrations' } })
      expect(loaded.structuredContent).toMatchObject({ workflow: 'integrations', next: expect.arrayContaining(['canonry_webflow_seo_context']) })
    })
  }
})
