import type { WebflowPageDetailDto, WebflowReadMetadata, WebflowSeoPageDto, WebflowChangesDto, WebflowSeoContextDto, WebflowSnapshotDto, WebflowSyncDto } from '@canonry/canonry-contracts'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ApiClient } from '../src/client.js'
import { type CanonryMcpScope, createCanonryMcpServer } from '../src/mcp/server.js'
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

async function callMcp(name: string, args: Record<string, unknown>, scope: CanonryMcpScope = 'all', credentialScopes?: readonly string[]) {
  const server = createCanonryMcpServer({ scope, credentialScopes, clientFactory: () => api })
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

function expectReadRequests(requests: readonly Request[], count: number, suffix: string, query: Record<string, string | string[]>) {
  expect(requests).toHaveLength(count)
  for (const request of requests) {
    const url = new URL(request.url)
    expect(request.method).toBe('GET')
    expect(url.pathname).toBe(`/canonry/api/v1/projects/${PROJECT}/webflow/${suffix}`)
    const expected = Object.entries(query).flatMap(([key, value]) => (
      Array.isArray(value) ? value.map(entry => [key, entry]) : [[key, value]]
    ))
    expect([...url.searchParams].sort()).toEqual(expected.sort())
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

it('returns distinct editor, live and server HTML evidence through CLI and MCP', async () => {
  const identity = 'webflow_inventory_identity_fixture-01234567'
  const include = 'metadata,source,crawl'
  const url = 'https://www.shop.example/news/launch'
  const evidence: WebflowSeoPageDto = {
    projectName: PROJECT, siteId: metadata.siteId, resourceId: 'item-14', identity, kind: 'cms',
    localeId: LOCALE_ID, cmsLocaleId: metadata.cmsLocaleId, url, observedAt,
    revision: 'editor-live-and-public-revision', coverage: 'complete', warnings: [],
    editorTitle: 'Draft title', liveTitle: 'Current Webflow title', publicTitle: 'Stale public title',
    source: {
      staged: null, live: null, stagedState: 'unrequested', liveState: 'unrequested',
      page: null, collection: null, differences: [],
    },
    publicHtml: {
      transport: {
        source: 'server-html', state: 'available', status: 200, observedAt, coverage: 'complete',
        requestedUrl: url, finalUrl: url, contentType: 'text/html', redirects: [], contentHash: 'public-revision',
      },
      metadata: [{ id: 'public-title-14', location: null, kind: 'title', name: null, value: 'Stale public title', resolvedUrl: null }],
      headings: [], content: [], links: [], images: [], schema: [], findings: [],
    },
    crawl: null,
    findings: [],
    canonicalIssues: [],
    sections: [{ section: 'metadata', total: 2, returned: 1, truncated: true }],
    total: 2, returned: 1, truncated: true, nextCursor: 'combined-evidence-cursor',
  }
  const requests = mockHttp(evidence)
  const cli = await invokeCli([
    'webflow', 'seo-page', PROJECT, '--id', identity, '--host', 'www.shop.example',
    '--locale', LOCALE_ID, '--include', include, '--cursor', CURSOR, '--limit', '3', '--format', 'json',
  ])
  const tags = { id: identity, host: 'www.shop.example', localeId: LOCALE_ID, include, cursor: CURSOR }
  const mcp = await callMcp('canonry_webflow_seo_page', { project: PROJECT, ...tags, limit: 3 })

  expect(cli.exitCode).toBeUndefined()
  expect(JSON.parse(cli.stdout)).toEqual(evidence)
  expect(mcp.isError).not.toBe(true)
  expect(mcp.structuredContent).toEqual(evidence)
  expectReadRequests(requests, 2, 'seo-page', { ...tags, limit: '3' })
})

const credentialCanary = 'webflow-credential-canary'

it.each([
  { kind: 'conflicting', selectors: { url: 'https://www.shop.example/about', id: credentialCanary } },
  { kind: 'malformed URL', selectors: { url: credentialCanary } },
])('rejects $kind SEO selectors without echoing values across CLI and MCP', async ({ selectors }) => {
  const requests = mockHttp({})
  const argv = Object.entries(selectors).flatMap(([key, value]) => [`--${key}`, value])
  const cli = await invokeCli(['webflow', 'seo-page', PROJECT, ...argv, '--format', 'json'])
  const mcp = await callMcp('canonry_webflow_seo_page', { project: PROJECT, ...selectors })

  expect(cli.exitCode).toBe(1)
  expect(JSON.parse(cli.stderr).error.code).toBe('VALIDATION_ERROR')
  expect(mcp.isError).toBe(true)
  expect(mcp.structuredContent).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  expect(cli.stdout + cli.stderr + JSON.stringify(mcp)).not.toContain(credentialCanary)
  expect(requests).toEqual([])
})

it('rejects Webflow SEO page inspection in stored-only mode before HTTP', async () => {
  const url = 'https://www.shop.example/about'
  const requests = mockHttp({})
  vi.stubEnv('CANONRY_STORED_ONLY', undefined)
  const cli = await invokeCli(['webflow', 'seo-page', PROJECT, '--url', url, '--stored-only', '--format', 'json'])
  expect(cli.exitCode).toBe(1)
  expect(JSON.parse(cli.stderr).error.code).toBe('STORED_ONLY_REFUSED')
  vi.unstubAllEnvs()
  await expect(callMcp('canonry_webflow_seo_page', { project: PROJECT, url }, 'stored-only'))
    .rejects.toMatchObject({ code: -32602, message: 'Tool canonry_webflow_seo_page not found' })
  expect(requests).toEqual([])
})

const savedSnapshot: WebflowSnapshotDto = {
  id: 'snapshot-public-42', projectId: 'project-1', siteId: metadata.siteId, localeId: LOCALE_ID, host: metadata.host,
  status: 'completed', full: true, catalogComplete: true, startedAt: observedAt, finishedAt: observedAt,
  analysisCoverage: 'pinned', analysisWarning: null,
  sourceRevision: 'public-42', total: 0, seen: 0, failure: null,
}

it('reads the same pinned SEO context through stored-only CLI and MCP', async () => {
  const receipt: WebflowSeoContextDto = {
    snapshot: savedSnapshot, latestAttempt: savedSnapshot, missing: null, urlMatch: { state: 'missing', identities: [] },
    rows: [], projectSignals: null, freshness: { startedAt: observedAt, finishedAt: observedAt },
    total: 0, returned: 0, truncated: false, nextCursor: null,
  }
  const requests = mockHttp(receipt)
  const url = 'https://www.shop.example/news/launch?version=1'
  const query = { snapshot: savedSnapshot.id, url, from: '2026-10-01', to: '2026-11-01', localeId: LOCALE_ID, collection: 'news' }
  vi.stubEnv('CANONRY_STORED_ONLY', undefined)
  const cli = await invokeCli([
    'webflow', 'seo-context', PROJECT, '--snapshot', query.snapshot, '--url', query.url,
    '--from', query.from, '--to', query.to, '--locale', query.localeId, '--collection', query.collection,
    '--include', 'content,links', '--stored-only', '--format', 'json',
  ])
  vi.unstubAllEnvs()
  const mcp = await callMcp('canonry_webflow_seo_context', { project: PROJECT, ...query, include: ['content', 'links'] }, 'stored-only')

  expect(cli.exitCode).toBeUndefined()
  expect(JSON.parse(cli.stdout)).toEqual(receipt)
  expect(mcp.structuredContent).toEqual(receipt)
  expectReadRequests(requests, 2, 'seo-context', { ...query, include: ['content', 'links'] })
})

it('keeps sync’s resume receipt on a narrow MCP grant and sends no request for a read-only credential', async () => {
  const resume = 'remaining-evidence-cursor'
  const retryAt = '2026-11-06T10:45:00.000Z'
  const receipt: WebflowSyncDto = {
    snapshot: {
      ...savedSnapshot, status: 'running', failure: 'provider_rate_limited',
      catalogComplete: false, total: null, finishedAt: null,
    },
    resume,
    retryAt,
  }
  const requests = mockHttp(receipt)
  const body = { localeId: LOCALE_ID, resume: CURSOR }
  const cli = await invokeCli([
    'webflow', 'sync', PROJECT, '--locale', LOCALE_ID, '--resume', CURSOR, '--format', 'json',
  ])
  const mcp = await callMcp('canonry_webflow_sync', { project: PROJECT, ...body }, 'all', ['webflow.sync'])
  await expect(callMcp('canonry_webflow_sync', { project: PROJECT, ...body }, 'read-only'))
    .rejects.toMatchObject({ code: -32602, message: 'Tool canonry_webflow_sync not found' })

  expect(cli.exitCode).toBeUndefined()
  expect(JSON.parse(cli.stdout)).toEqual(receipt)
  expect(mcp.structuredContent).toEqual(receipt)
  expect(requests).toHaveLength(2)
  for (const request of requests) {
    expect(request.method).toBe('POST')
    expect(new URL(request.url).pathname).toBe(`/canonry/api/v1/projects/${PROJECT}/webflow/sync`)
    expect(await request.json()).toEqual(body)
  }
})

it('returns a saved change page without rewriting its observation or evidence IDs', async () => {
  const receipt: WebflowChangesDto = {
    since: { ...savedSnapshot, id: 'snapshot-public-41' }, snapshot: savedSnapshot, removalsMeasured: true,
    rows: [{
      identity: 'cms-item-14-translation-fr', kind: 'changed', localeId: LOCALE_ID,
      oldObservationId: 'observation-41', newObservationId: 'observation-42',
      oldUrl: 'https://www.shop.example/news/old', newUrl: 'https://www.shop.example/news/new',
      urlChanged: true, publicationChanged: false,
      fields: [{ field: 'metadata', oldEvidenceIds: ['old-title'], newEvidenceIds: ['new-title'] }],
    }],
    total: 1, returned: 1, truncated: false, nextCursor: null,
  }
  const requests = mockHttp(receipt)
  const query = { since: receipt.since.id, snapshot: receipt.snapshot.id }
  const mcp = await callMcp('canonry_webflow_changes', { project: PROJECT, ...query }, 'stored-only')

  expect(mcp.structuredContent).toEqual(receipt)
  expectReadRequests(requests, 1, 'changes', query)
})

it('forwards quoted CSV metadata to the live preview route through CLI and MCP', async () => {
  const { writeFile, mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'webflow-meta-cli-'))
  try {
    const path = join(directory, 'metadata.csv')
    await writeFile(path, 'page,description,ogTitleCopied\r\nnews,"Script, ""metadata""",true\r\n')
    const body = { pages: [{ page: 'news', description: 'Script, "metadata"', ogTitleCopied: true }] }
    const receipt = { dryRun: true, rows: [{ status: 'preview', page: 'news' }] }
    const requests = mockHttp(receipt)
    const cli = await invokeCli(['webflow', 'set-meta', PROJECT, '--from', path, '--dry-run', '--format', 'json'])
    const mcp = await callMcp('canonry_webflow_page_meta_preview', { project: PROJECT, ...body })

    expect(cli.exitCode).toBeUndefined()
    expect(JSON.parse(cli.stdout)).toEqual(receipt)
    expect(mcp.structuredContent).toEqual(receipt)
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      expect([request.method, new URL(request.url).pathname]).toEqual(['POST', '/canonry/api/v1/projects/shop/webflow/page-meta/preview'])
      expect(await request.json()).toEqual(body)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('keeps every metadata row and exits 1 when a page was not found', async () => {
  const { writeFile, mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'webflow-meta-cli-'))
  try {
    const path = join(directory, 'metadata.json')
    const pages = [{ page: 'home', description: 'New' }, { page: 'unknown', description: 'New' }]
    await writeFile(path, JSON.stringify(pages))
    const receipt = { dryRun: false, rows: [
      { status: 'updated', page: 'home' }, { status: 'not_found', page: 'unknown', message: 'Page not found.' },
    ] }
    const requests = mockHttp(receipt)
    const cli = await invokeCli(['webflow', 'set-meta', PROJECT, '--from', path, '--format', 'json'])
    expect(cli.exitCode).toBe(1)
    expect(JSON.parse(cli.stdout)).toEqual(receipt)
    expect(JSON.parse(cli.stderr).error).toMatchObject({ code: 'WEBFLOW_PAGE_META_INCOMPLETE', details: { failed: [{ page: 'unknown', code: 'not_found' }] } })
    expect(requests).toHaveLength(1)
    expect(new URL(requests[0]!.url).pathname).toBe('/canonry/api/v1/projects/shop/webflow/page-meta')
    expect(await requests[0]!.json()).toEqual({ pages })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('blocks the live metadata preview in stored-only mode before HTTP', async () => {
  vi.stubEnv('CANONRY_STORED_ONLY', undefined)
  const requests = mockHttp({})
  const cli = await invokeCli([
    'webflow', 'set-meta', PROJECT, 'home', '--description', 'New', '--dry-run', '--stored-only', '--format', 'json',
  ])
  expect(cli.exitCode).toBe(1)
  expect(JSON.parse(cli.stderr).error).toMatchObject({ code: 'STORED_ONLY_REFUSED' })
  expect(requests).toEqual([])
})

it('returns the same public schema mismatch through CLI and MCP and refuses stored-only reads', async () => {
  const report = { siteId: metadata.siteId, itemId: 'draft', state: 'stale', templateEmbedMissing: false,
    differences: [{ blockId: 'article', pointer: '/@graph/0', field: 'headline', expected: 'a', observed: 'b' }] }
  const requests = mockHttp(report)
  const cli = await invokeCli(['webflow', 'schema-check', PROJECT, 'draft', '--locale', LOCALE_ID, '--format', 'json'])
  const args = { project: PROJECT, itemId: 'draft', localeId: LOCALE_ID }
  const result = await callMcp('canonry_webflow_schema_check', args)
  expect(JSON.parse(cli.stdout)).toEqual(report)
  expect(result.structuredContent).toEqual(report)
  await expect(callMcp('canonry_webflow_schema_check', args, 'stored-only')).rejects.toMatchObject({ code: -32602 })
  expectReadRequests(requests, 2, 'items/draft/schema-check', { localeId: LOCALE_ID })
})

it('forwards local Base64 image bytes without exposing a local path in CLI or MCP requests', async () => {
  const { writeFile, mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'webflow-upload-cli-'))
  const dataBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
  try {
    const invalid = await invokeCli(['webflow', 'upload-asset', PROJECT, '--file', directory, '--format', 'json'])
    expect(invalid.exitCode).toBe(1)
    expect(invalid.stderr).toContain('Use a regular image file')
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
