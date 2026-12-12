import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ApiClient } from '../src/client.js'
import { createCanonryMcpServer, type CanonryMcpScope } from '../src/mcp/server.js'

async function connect(scope: CanonryMcpScope, credentialScopes: string[]) {
  const server = createCanonryMcpServer({
    scope, credentialScopes, tiers: ['wordpress'],
    clientFactory: () => new ApiClient('https://fixture.invalid/canonry', 'cnry_fixture', { skipProbe: true }),
  })
  const client = new Client({ name: 'wordpress-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  onTestFinished(async () => { await client.close(); await server.close() })
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return client
}

it('keeps WordPress live data and approved edits behind their respective grants and checks the target before sending', async () => {
  const fetch = vi.fn(async (input: Request | URL | string, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init)
    if (req.method === 'GET') return Response.json({ env: 'live', pages: [] })
    return Response.json({
      id: 27, env: 'live', slug: 'hours', title: 'Hours', status: 'publish', content: '<p>Open until 6</p>',
      seo: { title: null, description: null, noindex: null },
    })
  })
  vi.stubGlobal('fetch', fetch)
  onTestFinished(() => { vi.unstubAllGlobals() })
  const reader = await connect('all', ['read'])
  const restricted = await connect('all', ['read', 'research.run'])
  const stored = await connect('stored-only', ['*'])
  const writer = await connect('all', ['*'])
  const read = { name: 'canonry_wordpress_pages', arguments: { project: 'acme', env: 'live' } }
  const name = 'canonry_wordpress_update_page'
  const edit = { project: 'acme', currentSlug: 'hours', content: '<p>Open until 6</p>' }
  const approved = { ...edit, env: 'live', confirm: true }

  await expect(stored.callTool(read)).rejects.toMatchObject({ code: -32602, message: 'Tool canonry_wordpress_pages not found' })
  for (const client of [reader, restricted]) {
    await expect(client.callTool({ name, arguments: approved })).rejects.toMatchObject({ code: -32602, message: 'Tool canonry_wordpress_update_page not found' })
  }
  for (const args of [{ ...edit, env: 'live' }, { ...edit, confirm: true }, { ...approved, appPassword: 'do-not-send' }]) {
    const denied = await writer.callTool({ name, arguments: args })
    expect(denied.isError).toBe(true)
    expect(denied.structuredContent).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    expect(JSON.stringify(denied)).not.toContain('do-not-send')
  }
  expect(fetch).not.toHaveBeenCalled()
  expect((await reader.callTool(read)).structuredContent).toEqual({ env: 'live', pages: [] })
  expect((await writer.callTool({ name, arguments: approved })).structuredContent).toMatchObject({ env: 'live', slug: 'hours', content: edit.content })
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('requires a target and approval for each draft write and sends only the selected site and edit', async () => {
  const draft = {
    id: 17, env: 'staging', slug: 'news', title: 'News', status: 'draft', revision: 'e'.repeat(64), modifiedAt: '2026-12-07T15:02:00Z',
    link: null, reference: 'article-17', content: '', excerpt: '', categories: [1], tags: [], author: 1, featuredMedia: 0,
  }
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    writes.push(await request.json())
    return Response.json(request.method === 'POST' ? { ...draft, adopted: false } : draft)
  })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const writer = await connect('all', ['*'])
  for (const [name, target, fields] of [
    ['canonry_wordpress_create_post', {}, { title: 'News', slug: 'news', reference: 'article-17' }],
    ['canonry_wordpress_update_post', { id: 17 }, { title: 'News', expectedRevision: draft.revision }],
  ] as const) {
    const args = { project: 'acme', ...target, ...fields }
    for (const missing of [{ env: 'staging' }, { confirm: true }]) {
      const refused = await writer.callTool({ name, arguments: { ...args, ...missing } })
      expect(refused.structuredContent).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    }
    expect(writes).toEqual([])
    const saved = await writer.callTool({ name, arguments: { ...args, env: 'staging', confirm: true } })
    expect(saved.structuredContent).toMatchObject(draft)
    expect(writes.splice(0)).toEqual([{ ...fields, env: 'staging' }])
  }
})
