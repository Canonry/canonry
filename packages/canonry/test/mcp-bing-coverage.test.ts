import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BingCoverageSummaryDto } from '@canonry/canonry-contracts'
import { ApiClient } from '../src/client.js'
import { createCanonryMcpServer } from '../src/mcp/server.js'

const INSPECTED_AT = '2026-10-05T12:00:00.000Z'
const COVERAGE: BingCoverageSummaryDto = {
  summary: { total: 3, indexed: 1, notIndexed: 1, unknown: 1, percentage: 33.333333 },
  lastInspectedAt: INSPECTED_AT,
  indexed: [{ id: 'indexed', url: 'https://example.com/indexed', inIndex: true, inspectedAt: INSPECTED_AT }],
  notIndexed: [{ id: 'not-indexed', url: 'https://example.com/not-indexed', inIndex: false, inspectedAt: INSPECTED_AT }],
  unknown: [{ id: 'unknown', url: 'https://example.com/unknown', inIndex: null, inspectedAt: INSPECTED_AT }],
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(close => close()))
  vi.unstubAllGlobals()
})

async function connect(options: { body?: unknown; status?: number; progressive?: boolean; scope?: 'all' | 'read-only' } = {}) {
  const requests: Request[] = []
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(input instanceof Request ? input : new Request(input, init))
    return new Response(JSON.stringify(options.body ?? COVERAGE), {
      status: options.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fetch)
  const server = createCanonryMcpServer({
    scope: options.scope ?? 'all',
    ...(options.progressive ? {} : { tiers: ['core', 'bing'] }),
    clientFactory: () => new ApiClient('https://canonry.test/canonry', 'cnry_project_read', { skipProbe: true }),
  })
  const client = new Client({ name: 'bing-coverage-test', version: '1' }, { capabilities: {} })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  cleanups.push(async () => { await client.close(); await server.close() })
  return { client, requests, fetch }
}

describe('Bing coverage MCP transport', () => {
  it.each(['simple', 'advanced'])('preserves stored coverage for the %s project through the authenticated public read', async project => {
    const { client, requests } = await connect()
    const result = await client.callTool({ name: 'canonry_bing_coverage', arguments: { project } })
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual(COVERAGE)
    const content = result.content.find(part => part.type === 'text')
    expect(JSON.parse(content!.text)).toEqual(COVERAGE)
    expect(requests).toHaveLength(1)
    const request = requests[0]!
    expect(request.method).toBe('GET')
    expect(new URL(request.url).pathname).toBe(`/canonry/api/v1/projects/${project}/bing/coverage`)
    expect(new URL(request.url).search).toBe('')
    expect(request.headers.get('authorization')).toBe('Bearer cnry_project_read')
  })

  it('loads the coverage tool through the progressive Bing toolkit', async () => {
    const { client, fetch } = await connect({ progressive: true })
    expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('canonry_bing_coverage')
    const loaded = await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'bing' } })
    expect(loaded.isError).not.toBe(true)
    expect(new Set((await client.listTools()).tools.filter(tool => tool.name.startsWith('canonry_bing_')).map(tool => tool.name)))
      .toEqual(new Set([
        'canonry_bing_status',
        'canonry_bing_connect',
        'canonry_bing_sign_in',
        'canonry_bing_sites',
        'canonry_bing_set_site',
        'canonry_bing_coverage',
        'canonry_bing_coverage_history',
        'canonry_bing_inspections',
        'canonry_bing_performance',
        'canonry_bing_submit_sitemap',
        'canonry_bing_sync',
        'canonry_bing_traffic',
        'canonry_bing_queries',
        'canonry_bing_pages',
        'canonry_bing_crawl_stats',
        'canonry_bing_sitemaps',
        'canonry_bing_site',
        'canonry_bing_keyword_demand',
        'canonry_bing_query_pages',
        'canonry_bing_page_queries',
        'canonry_bing_query_history',
        'canonry_bing_url_traffic',
        'canonry_bing_keywords',
        'canonry_bing_url_children',
        'canonry_bing_links',
        'canonry_bing_link_history',
        'canonry_bing_fetched_urls',
        'canonry_bing_inspect_url',
        'canonry_bing_inspect_sitemap',
        'canonry_bing_request_indexing',
        'canonry_bing_disconnect',
      ]))
    expect(fetch).not.toHaveBeenCalled()
    expect((await client.callTool({ name: 'canonry_bing_coverage', arguments: { project: 'simple' } })).structuredContent)
      .toEqual(COVERAGE)
  })

  it.each([false, true])('hides and refuses coverage in read-only %s catalogs without HTTP', async progressive => {
    const { client, requests } = await connect({ progressive, scope: 'read-only' })
    if (progressive) {
      const loaded = await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'bing' } })
      expect(loaded.isError).not.toBe(true)
    }
    expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('canonry_bing_coverage')
    await expect(client.callTool({ name: 'canonry_bing_coverage', arguments: { project: 'simple' } })).rejects.toMatchObject({ code: -32602, message: 'Tool canonry_bing_coverage not found' })
    expect(requests).toHaveLength(0)
  })

  it('preserves the API permission refusal without broadening the credential', async () => {
    const error = { error: { code: 'FORBIDDEN', message: 'This key cannot read that project.', details: { project: 'foreign' } } }
    const { client, requests } = await connect({ body: error, status: 403 })
    const result = await client.callTool({ name: 'canonry_bing_coverage', arguments: { project: 'foreign' } })
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toEqual({ error: { ...error.error, details: { project: 'foreign', httpStatus: 403 } } })
    expect(requests).toHaveLength(1)
    expect(requests[0]!.headers.get('authorization')).toBe('Bearer cnry_project_read')
  })

  it('refuses ambiguous, repeated or credential-bearing indexing targets before spending Bing quota', async () => {
    const url = 'https://example.com/articles/acme'
    const receipt = {
      summary: { total: 1, succeeded: 1, failed: 0 },
      results: [{ url, sent: true, status: 'success', submittedAt: INSPECTED_AT }],
    }
    const { client, requests } = await connect({ body: receipt })
    const submit = (input: Record<string, unknown>) => client.callTool({
      name: 'canonry_bing_request_indexing', arguments: { project: 'advanced', confirm: true, ...input },
    })
    for (const args of [
      { urls: [url], allUnindexed: true }, { urls: [url, url] },
      { urls: ['https://name:secret@example.com/articles/acme'] }, { urls: ['not a URL'] },
    ]) {
      expect((await submit(args)).structuredContent).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    }
    expect(requests).toHaveLength(0)
    expect((await submit({ urls: [url] })).structuredContent).toEqual(receipt)
    expect(requests).toHaveLength(1)
    expect(await requests[0]!.json()).toEqual({ urls: [url] })
  })

  it('rejects an empty project before reading the API', async () => {
    const { client, fetch } = await connect()
    const result = await client.callTool({ name: 'canonry_bing_coverage', arguments: { project: '' } })
    expect(result.isError).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  })
})
