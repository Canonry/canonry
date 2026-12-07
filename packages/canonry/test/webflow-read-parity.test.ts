import type { WebflowPageDetailDto, WebflowReadMetadata } from '@canonry/canonry-contracts'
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

const PAGE_ID = '000000000000000000000013'
const LOCALE_ID = '000000000000000000000014'
const CURSOR = 'opaque+/=cursor'
const PROJECT = 'shop'
const TOKEN = 'cnry_webflow_fixture'

const observedAt = '2026-11-06T10:42:00.000Z'
const metadata: WebflowReadMetadata = {
  projectName: PROJECT, siteId: '000000000000000000000001', source: 'webflow-data-api', observedAt,
  localeId: LOCALE_ID, cmsLocaleId: '000000000000000000000015',
  host: 'www.shop.example', hostState: 'selected', coverage: 'partial', revision: observedAt, warnings: [],
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function mockHttp(body: unknown) {
  const requests: Request[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    requests.push(request)
    return Response.json(body)
  }))
  api = new ApiClient('https://canonry.test/canonry', TOKEN, { skipProbe: true })
  return requests
}

async function callMcp(name: string, args: Record<string, unknown>, scope: 'all' | 'stored-only' = 'all') {
  const server = createCanonryMcpServer({ scope, clientFactory: () => api })
  const client = new Client({ name: 'webflow-read-parity', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'webflow' } })
    return await client.callTool({ name, arguments: args })
  } finally {
    await client.close()
    await server.close()
  }
}

function expectReadRequests(requests: readonly Request[], count: number, suffix: string, query: Record<string, string>) {
  expect(requests).toHaveLength(count)
  for (const request of requests) {
    const url = new URL(request.url)
    expect(request.method).toBe('GET')
    expect(url.pathname).toBe(`/canonry/api/v1/projects/${PROJECT}/webflow/${suffix}`)
    expect(Object.fromEntries(url.searchParams)).toEqual(query)
    expect(request.headers.get('authorization')).toBe(`Bearer ${TOKEN}`)
  }
}

it('forwards the same bounded page read and returns ordered evidence through CLI and MCP', async () => {
  const evidence: WebflowPageDetailDto = {
    ...metadata,
    page: {
      id: PAGE_ID, identity: `shop/page/${PAGE_ID}/${LOCALE_ID}`, title: 'About the shop', slug: 'about',
      parentId: null, collectionId: null, localeId: LOCALE_ID, lastUpdated: observedAt,
      draft: false, archived: false, isBranch: false, isCollectionTemplate: false, shouldPublish: true,
      publishedPath: '/about', publication: 'reported_published',
      seo: { title: 'About the shop', description: null }, openGraph: { title: null, description: null },
      url: 'https://www.shop.example/about', urlState: 'candidate',
    },
    domState: 'available',
    lastUpdated: observedAt,
    branchId: null,
    components: null,
    warnings: [{ code: 'missingScope', resource: 'components', detail: 'components:read' }],
    nodes: [
      { id: 'source-heading', type: 'heading', text: { text: 'Original headline' }, headingLevels: [1] },
      { id: 'source-link', type: 'text', text: { text: 'Contact', html: '<a href="/contact">Contact</a>' } },
      { id: 'source-image', type: 'image', image: { assetId: 'asset-1', alt: 'Warehouse aisle' } },
    ],
    total: 14,
    truncated: true,
    nextCursor: 'resume+exact/page',
  }
  const requests = mockHttp(evidence)
  const cli = await invokeCli([
    'webflow', 'page', PROJECT, PAGE_ID, '--locale', LOCALE_ID, '--cursor', CURSOR, '--limit', '3', '--include', 'components', '--format', 'json',
  ])
  const mcp = await callMcp('canonry_webflow_page', { project: PROJECT, pageId: PAGE_ID, localeId: LOCALE_ID, cursor: CURSOR, limit: 3, include: 'components' })

  expect(cli.exitCode).toBeUndefined()
  expect(JSON.parse(cli.stdout)).toEqual(evidence)
  expect(mcp.isError).not.toBe(true)
  expect(mcp.structuredContent).toEqual(evidence)
  expectReadRequests(requests, 2, `pages/${PAGE_ID}`, { localeId: LOCALE_ID, cursor: CURSOR, limit: '3', include: 'components' })
})

it('refuses a provider-backed page read in stored-only MCP before HTTP', async () => {
  const requests = mockHttp({})
  await expect(callMcp('canonry_webflow_page', { project: PROJECT, pageId: PAGE_ID }, 'stored-only'))
    .rejects.toMatchObject({ code: -32602, message: 'Tool canonry_webflow_page not found' })
  expect(requests).toEqual([])
})

it('preserves collection, locale, state, reference and staged/live selectors on item reads', async () => {
  const evidence = {
    ...metadata,
    total: 2,
    truncated: false,
    nextCursor: null,
    warnings: [{ code: 'duplicateReference', resource: 'items', detail: 'r-1' }],
    rows: [
      { id: 'item-a', reference: 'r-1', isDraft: true, lastPublished: null },
      { id: 'item-b', reference: 'r-1', isDraft: false, changedSincePublish: true },
    ],
  }
  const requests = mockHttp(evidence)
  const cli = await invokeCli([
    'webflow', 'items', PROJECT, '--collection', 'news', '--locale', LOCALE_ID,
    '--state', 'changed', '--reference', 'r-1', '--source', 'both', '--format', 'json',
  ])

  expect(cli.exitCode).toBeUndefined()
  expect(JSON.parse(cli.stdout)).toEqual(evidence)
  expectReadRequests(requests, 1, 'items', {
    collection: 'news', localeId: LOCALE_ID, state: 'changed', reference: 'r-1', source: 'both',
  })
})

it('forwards an exact staged revision from CLI and MCP, and surfaces a readback mismatch to CLI callers', async () => {
  const receipt = {
    itemId: 'draft', collectionId: 'blog', cmsLocaleId: LOCALE_ID, lastUpdated: observedAt,
    reference: 'r-1', adopted: false, live: false, applied: ['summary'], mismatched: [],
  }
  const requests = mockHttp(receipt)
  const cli = await invokeCli(['webflow', 'update-item', PROJECT, 'draft', '--expected-updated', observedAt, '--summary', 'Small change', '--locale', LOCALE_ID, '--format', 'json'])
  const mcp = await callMcp('canonry_webflow_update_item', {
    project: PROJECT, itemId: 'draft', expectedUpdated: observedAt, localeId: LOCALE_ID, summary: 'Small change',
  })
  expect(JSON.parse(cli.stdout)).toEqual(receipt)
  expect(mcp.structuredContent).toEqual(receipt)
  for (const request of requests) {
    expect(request.method).toBe('PATCH')
    expect(new URL(request.url).pathname).toBe('/canonry/api/v1/projects/shop/webflow/items/draft')
    expect(await request.json()).toEqual({ expectedUpdated: observedAt, summary: 'Small change', localeId: LOCALE_ID })
  }

  vi.stubGlobal('fetch', async () => Response.json({ error: {
    code: 'PROVIDER_ERROR', message: 'Webflow accepted the write, but its staged read-back disagrees.', details: { applied: [], mismatched: ['summary'] },
  } }, { status: 502 }))
  const failed = await invokeCli(['webflow', 'update-item', PROJECT, 'draft', '--expected-updated', observedAt, '--summary', 'Small change', '--format', 'json'])
  expect(failed.exitCode).toBe(2)
  expect(JSON.parse(failed.stderr)).toMatchObject({ error: { code: 'PROVIDER_ERROR', details: { mismatched: ['summary'] } } })
})

it('forwards local Base64 image bytes without exposing a local path in CLI or MCP requests', async () => {
  const { writeFile, mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'webflow-upload-cli-'))
  const dataBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
  try {
    const path = join(directory, 'hero.png')
    await writeFile(path, Buffer.from(dataBase64, 'base64'))
    const receipt = { id: '660d907ab9e91e3e9f56385e', libraryAlt: '', libraryAltState: 'empty', format: 'png' }
    const requests = mockHttp(receipt)
    const body = { fileName: 'hero.png', dataBase64, alt: '' }
    const cli = await invokeCli(['webflow', 'upload-asset', PROJECT, '--file', path, '--alt', '', '--format', 'json'])
    const mcp = await callMcp('canonry_webflow_upload_asset', { project: PROJECT, ...body })
    expect(cli.exitCode).toBeUndefined()
    expect(JSON.parse(cli.stdout)).toEqual(receipt)
    expect(mcp.structuredContent).toEqual(receipt)
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      expect(request.method).toBe('POST')
      expect(new URL(request.url).pathname).toBe('/canonry/api/v1/projects/shop/webflow/assets/upload')
      expect(await request.json()).toEqual(body)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('sends a decorative empty alt in an image-only staged item update', async () => {
  const assetId = '660d907ab9e91e3e9f56385e'
  const receipt = { itemId: 'draft', applied: ['hero'], live: false }
  const requests = mockHttp(receipt)
  const cli = await invokeCli(['webflow', 'update-item', PROJECT, 'draft', '--expected-updated', observedAt,
    '--image', 'hero=asset:' + assetId, '--image-alt', 'hero=', '--format', 'json'])
  expect(cli.exitCode).toBeUndefined()
  expect(JSON.parse(cli.stdout)).toEqual(receipt)
  expect(await requests[0]!.json()).toEqual({ expectedUpdated: observedAt, images: [{ slug: 'hero', assetId, alt: '' }] })
})
