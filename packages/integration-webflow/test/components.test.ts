import { describe, expect, it } from 'vitest'
import { createWebflowClient, readPageComponents, type WebflowPageContent } from '../src/index.js'
import dom from './fixtures/component-dom.json' with { type: 'json' }
import defaults from './fixtures/component-properties.json' with { type: 'json' }
import page from './fixtures/page-dom.json' with { type: 'json' }

const instance = page.nodes.find(n => n.type === 'component-instance')!
const content: WebflowPageContent = {
  pageId: page.pageId, branchId: null, lastUpdated: page.lastUpdated, truncated: false, nextOffset: null, total: 2,
  nodes: [
    { id: 'first', type: 'component-instance', componentId: dom.componentId, propertyOverrides: [] },
    { id: 'second', type: 'component-instance', componentId: dom.componentId,
      propertyOverrides: [{ ...instance.propertyOverrides![0]!, text: { html: null, text: 'Custom headline' } }] },
  ],
}

describe('Webflow page component evidence', () => {
  it('keeps inherited and overridden properties distinct, caches definitions and bounds cycles', async () => {
    const requests: string[] = []
    const nestedId = dom.nodes[0]!.componentId
    const client = createWebflowClient({
      siteId: 'fixture-site', token: 'test-token',
      fetchImpl: async (input, init) => {
        const url = new URL(input)
        if (init.method !== 'GET' || url.searchParams.get('localeId') !== 'fr') return new Response(null, { status: 400 })
        requests.push(url.pathname)
        const base = '/v2/sites/fixture-site/components/'
        if (url.pathname === base + dom.componentId + '/dom') return Response.json(dom)
        if (url.pathname === base + dom.componentId + '/properties') return Response.json(defaults)
        if (url.pathname === base + nestedId + '/dom') return Response.json({
          componentId: nestedId, nodes: [content.nodes[0]], pagination: { limit: 100, offset: 0, total: 1 },
        })
        if (url.pathname === base + nestedId + '/properties') return Response.json({
          componentId: nestedId, properties: [], pagination: { limit: 100, offset: 0, total: 0 },
        })
        return new Response(null, { status: 404 })
      },
    })
    const result = await readPageComponents(client, content, 'fr')
    const [first, second] = result.filter(x => x.instancePath.length === 1)
    expect(first?.properties[0]).toEqual({ default: defaults.properties[0], override: null,
      effective: defaults.properties[0], propertyId: defaults.properties[0]!.propertyId })
    expect(second?.properties[0]).toMatchObject({ default: defaults.properties[0],
      override: { text: { text: 'Custom headline' } }, effective: { text: { text: 'Custom headline' } } })
    expect(second?.properties[1]?.effective).toEqual(defaults.properties[1])
    expect(result.filter(x => x.coverage === 'cycle').map(x => x.instancePath)).toEqual([
      ['first', dom.nodes[0]!.id, 'first'], ['first', dom.nodes[1]!.id, 'first'],
      ['second', dom.nodes[0]!.id, 'first'], ['second', dom.nodes[1]!.id, 'first'],
    ])
    expect(requests).toHaveLength(4)
    expect(new Set(requests).size).toBe(4)
  })

  it('preserves each occurrence and its override when component scope is missing', async () => {
    const client = createWebflowClient({
      siteId: 'fixture-site', token: 'test-token', fetchImpl: async () => new Response(null, { status: 403 }),
    })
    expect(await readPageComponents(client, content)).toMatchObject([
      { instancePath: ['first'], coverage: 'scope', properties: [], nodes: [] },
      { instancePath: ['second'], coverage: 'scope', properties: [{ default: null,
        effective: { text: { text: 'Custom headline' } } }] },
    ])
  })

  it('keeps readable component DOM when Webflow denies the properties endpoint', async () => {
    const node = { id: 'heading', type: 'text', text: { html: '<h2>Read this</h2>', text: 'Read this' } }
    const client = createWebflowClient({
      siteId: 'fixture-site', token: 'test-token',
      fetchImpl: async input => new URL(input).pathname.endsWith('/properties')
        ? new Response(null, { status: 403 })
        : Response.json({ componentId: dom.componentId, nodes: [node], pagination: { limit: 100, offset: 0, total: 1 } }),
    })
    expect(await readPageComponents(client, content)).toMatchObject([
      { coverage: 'scope', nodes: [node], properties: [] },
      { coverage: 'scope', nodes: [node], properties: [{ default: null }] },
    ])
  })

  it('resolves nested component overrides that omit their label', async () => {
    const nestedId = dom.nodes[0]!.componentId
    const property = defaults.properties[0]!
    const node = {
      id: 'nested', type: 'component-instance', componentId: nestedId,
      propertyOverrides: [{ propertyId: property.propertyId, type: property.type, text: { text: 'Nested headline' } }],
    }
    const client = createWebflowClient({
      siteId: 'fixture-site', token: 'test-token',
      fetchImpl: async input => {
        const path = new URL(input).pathname
        if (path.endsWith('/properties')) {
          return Response.json({ ...defaults, componentId: path.includes(nestedId) ? nestedId : dom.componentId })
        }
        return path.includes(nestedId) ? Response.json({
          componentId: nestedId, nodes: [], pagination: { limit: 100, offset: 0, total: 0 },
        }) : Response.json({ ...dom, nodes: [node], pagination: { limit: 100, offset: 0, total: 1 } })
      },
    })

    const entries = await readPageComponents(client, { ...content, nodes: [content.nodes[0]!] })
    expect(entries).toMatchObject([
      { instancePath: ['first'], coverage: 'complete' },
      { instancePath: ['first', 'nested'], coverage: 'complete', properties: expect.arrayContaining([
        expect.objectContaining({
          propertyId: property.propertyId,
          effective: { ...property, text: { text: 'Nested headline' } },
        }),
      ]) },
    ])
  })

  it('caps repeated top-level occurrences and marks the omitted tail', async () => {
    const client = createWebflowClient({
      siteId: 'fixture-site', token: 'test-token',
      fetchImpl: async input => Response.json(new URL(input).pathname.endsWith('/properties') ? defaults : {
        componentId: dom.componentId, nodes: [], pagination: { limit: 100, offset: 0, total: 0 },
      }),
    })
    const nodes = Array.from({ length: 80 }, (_, index) => ({ ...content.nodes[0]!, id: String(index) }))
    const result = await readPageComponents(client, { ...content, nodes, total: nodes.length })
    expect(result).toHaveLength(50)
    expect(result.at(-1)).toMatchObject({ coverage: 'truncated', instancePath: ['49'] })
  })

  it('never attributes properties returned for another definition to the requested component', async () => {
    const client = createWebflowClient({
      siteId: 'fixture-site', token: 'test-token',
      fetchImpl: async input => Response.json(new URL(input).pathname.endsWith('/properties')
        ? { ...defaults, componentId: 'different' } : dom),
    })
    expect((await readPageComponents(client, content)).filter(row => row.instancePath.length === 1)).toMatchObject([
      { coverage: 'unavailable', properties: [] },
      { coverage: 'unavailable', properties: [{ default: null }] },
    ])
  })
})

it('retains missing permissions at the expansion boundary', async () => {
  const client = createWebflowClient({
    siteId: 'fixture-site', token: 'test-token', fetchImpl: async () => new Response(null, { status: 403 }),
  })
  const nodes = Array.from({ length: 51 }, (_, index) => ({ ...content.nodes[0]!, id: String(index) }))
  const entries = await readPageComponents(client, { ...content, nodes, total: nodes.length })
  expect(entries).toHaveLength(50)
  expect(entries.at(-1)).toMatchObject({ instancePath: ['49'], coverage: 'scope' })
})

it('stops component expansion as soon as Webflow asks for a long cooldown', async () => {
  let requests = 0
  const client = createWebflowClient({
    siteId: 'fixture-site', token: 'test-token', fetchImpl: async () => {
      requests++
      return new Response(null, { status: 429, headers: { 'Retry-After': '60' } })
    },
  })
  await expect(readPageComponents(client, content)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 60000 })
  expect(requests).toBe(1)
})
