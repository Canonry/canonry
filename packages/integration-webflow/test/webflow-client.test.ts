import { afterEach, describe, expect, test, vi } from 'vitest'
import { createWebflowClient, WebflowApiError } from '../src/index.js'
import type { WebflowConnection } from '../src/index.js'
import fixture from './fixtures/disposable-site.json' with { type: 'json' }
import domFixture from './fixtures/page-dom.json' with { type: 'json' }

const TOKEN = 'canary-token-123'

function setup(transport: WebflowConnection['fetchImpl'], siteId = 'test-site') {
  const fetchImpl = vi.fn(transport)
  const client = createWebflowClient({ siteId, token: TOKEN, fetchImpl })
  return { client, fetchImpl }
}

afterEach(() => vi.useRealTimers())

describe('Webflow Data API client', () => {
  test('reads captured site, page and CMS data with nulls and custom fields', async () => {
    const sitePath = `/v2/sites/${fixture.site.id}`
    const collectionPath = `/v2/collections/${fixture.collection.id}`
    const captures = new Map<string, unknown>([
      [sitePath, fixture.site],
      [`${sitePath}/pages?limit=1&offset=0`, fixture.pages],
      [`/v2/pages/${fixture.page.id}`, fixture.page],
      [`/v2/pages/${fixture.templatePage.id}`, fixture.templatePage],
      [`/v2/pages/${fixture.homePage.id}`, fixture.homePage],
      [`${sitePath}/collections`, fixture.collections],
      [collectionPath, fixture.collection],
      [`${collectionPath}/items?limit=100&offset=0`, fixture.items],
      [`${collectionPath}/items/${fixture.item.id}`, fixture.item],
      [`${sitePath}/assets?limit=1&offset=0`, fixture.assets],
      [`/v2/assets/${fixture.asset.id}`, fixture.asset],
    ])
    const { client } = setup(async (input, init) => {
      const url = new URL(input)
      url.searchParams.sort()
      const body = captures.get(url.pathname + url.search)
      if (init?.method !== 'GET' || body === undefined) return new Response(null, { status: 404 })
      return Response.json(body)
    }, fixture.site.id)

    const [site, pages, page, template, home, collections, collection, items, item, assets, asset] = await Promise.all([
      client.getSite(), client.listPages({ cap: 1 }), client.getPage(fixture.page.id),
      client.getPage(fixture.templatePage.id), client.getPage(fixture.homePage.id),
      client.listCollections(), client.getCollection(fixture.collection.id),
      client.listItems(fixture.collection.id), client.getItem(fixture.collection.id, fixture.item.id),
      client.listAssets({ cap: 1 }), client.getAsset(fixture.asset.id),
    ])

    expect(site).toMatchObject({ id: fixture.site.id, locales: null, customDomains: [] })
    expect(pages).toMatchObject({ rows: [page], total: 7, truncated: true, nextOffset: 1 })
    expect(page).toMatchObject({ seo: { description: null }, openGraph: { title: null, description: null } })
    expect(template).toMatchObject({
      collectionId: fixture.collection.id,
      openGraph: { titleCopied: null, descriptionCopied: null },
    })
    expect(home).toMatchObject({ slug: null })
    expect(collections).toMatchObject({ rows: [fixture.collections.collections[0]], total: 1, truncated: false })
    expect(collection.fields).toContainEqual(expect.objectContaining({ displayName: 'Canonry Reference', helpText: null, validations: null }))
    expect(items).toMatchObject({ rows: [{ id: item.id, isDraft: true }], total: 1, truncated: false })
    expect(item).toMatchObject({
      lastPublished: null, isDraft: true,
      fieldData: { 'canonry-reference': 'canonry-client-1625', 'post-body': '<p>Test draft.</p>' },
    })
    expect(assets).toMatchObject({ rows: [expect.objectContaining({ id: asset.id })], total: 38, truncated: true, nextOffset: 1 })
    expect(asset).toMatchObject({ altText: null, hostedUrl: fixture.asset.hostedUrl })
  })

  test('decodes captured staged write receipts and keeps their custom fields', async () => {
    const collectionPath = `/v2/collections/${fixture.collection.id}`
    const captures = new Map<string, Response>([
      [`POST ${collectionPath}/fields`, Response.json(fixture.createField)],
      [`POST ${collectionPath}/items?skipInvalidFiles=false`, Response.json(fixture.createItem, { status: 202 })],
      [`PATCH ${collectionPath}/items/${fixture.item.id}?skipInvalidFiles=false`, Response.json(fixture.updateItem)],
    ])
    const { client } = setup(async (input, init) => {
      const url = new URL(input)
      return captures.get(`${init?.method} ${url.pathname}${url.search}`) ?? new Response(null, { status: 404 })
    }, fixture.site.id)

    const field = await client.createField(fixture.collection.id, { type: 'PlainText', displayName: 'Canonry Reference' })
    const draft = await client.createItem(fixture.collection.id, { isDraft: true, fieldData: fixture.createItem.fieldData })
    const revised = await client.updateItem(fixture.collection.id, draft.id, { fieldData: { summary: 'Verified draft' } })

    expect(field).toMatchObject({ id: fixture.createField.id, type: 'PlainText', helpText: null })
    expect(draft).toMatchObject({ id: fixture.item.id, isDraft: true, lastPublished: null })
    expect(revised).toMatchObject({ id: draft.id, isDraft: true, fieldData: { summary: 'Verified draft' } })
  })

  test('reads paged DOM content with localized requests and preserves fields needed for SEO', async () => {
    // The representative nodes came from the captured page. The extra nodes and windows simulate pagination.
    const unknown = { id: 'future-node', type: 'future-provider-node', attributes: { 'aria-label': 'Fixture label' } }
    const template = domFixture.nodes.find((node) => node.type === 'text')!
    const nodes = Array.from({ length: 110 }, (_, index) => ({ ...template, id: `fixture-node-${index}` }))
    const sourceNodes = [...nodes.slice(0, 2), ...domFixture.nodes, ...nodes.slice(8, 102), unknown, ...nodes.slice(103)]
    const path = `/v2/pages/${domFixture.pageId}/dom`
    const { client, fetchImpl } = setup(async (input) => {
      const url = new URL(input)
      if (url.pathname !== path || url.searchParams.get('localeId') !== 'fixture-locale') {
        return new Response(null, { status: 404 })
      }
      const offset = Number(url.searchParams.get('offset'))
      const limit = Number(url.searchParams.get('limit'))
      return Response.json({
        ...domFixture,
        nodes: sourceNodes.slice(offset, offset + limit),
        pagination: { offset, limit, total: sourceNodes.length },
      })
    })

    const content = await client.getPageContent(domFixture.pageId, { localeId: 'fixture-locale', offset: 2, cap: 101 })

    expect(content).toMatchObject({
      pageId: domFixture.pageId,
      branchId: null,
      lastUpdated: domFixture.lastUpdated,
      total: 110,
      truncated: true,
      nextOffset: 103,
    })
    expect(content.nodes).toHaveLength(101)
    expect(content.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'text',
        text: { html: '<h2><span>Sample text</span>Sample text</h2>', text: 'Sample text' },
        attributes: { 'animation-element': 'Sample text' },
      }),
      expect.objectContaining({ type: 'image', image: { alt: 'Sample alt', assetId: '000000000000000000000116' } }),
      expect.objectContaining({
        type: 'component-instance',
        componentId: '000000000000000000000111',
        propertyOverrides: [{
          propertyId: '000000000000000000000112',
          type: 'Plain Text',
          label: 'Sample text',
          text: { html: null, text: 'Sample text' },
        }],
      }),
      expect.objectContaining({ type: 'html-embed', html: '<svg>Sample text<path>Sample text</svg>' }),
    ]))
    expect(content.nodes.at(-1)).toEqual({
      id: 'future-node', type: 'unknown', nodeType: 'future-provider-node', attributes: { 'aria-label': 'Fixture label' },
    })
    expect(fetchImpl.mock.calls.map(([input]) => {
      const { searchParams } = new URL(input)
      return [searchParams.get('offset'), searchParams.get('limit')]
    })).toEqual([['2', '100'], ['102', '1']])
  })

  test.each([
    ['a different page', { pageId: 'different-page' }, 'upstream'],
    ['a different revision', { lastUpdated: '2026-06-11T16:31:58.351Z' }, 'conflict'],
    ['a different branch', { branchId: 'different-branch' }, 'conflict'],
    ['a different total', { pagination: { offset: 1, limit: 100, total: 3 } }, 'conflict'],
    ['an unknown revision', { lastUpdated: null }, 'conflict'],
  ] as const)('refuses to combine DOM windows with %s', async (_reason, second, kind) => {
    const { client, fetchImpl } = setup(async (input) => {
      const offset = Number(new URL(input).searchParams.get('offset'))
      return Response.json({
        ...domFixture,
        nodes: domFixture.nodes.slice(offset, offset + 1),
        pagination: { offset, limit: 100, total: 2 },
        ...(offset === 0 ? {} : second),
      })
    })

    await expectSafeError(client.getPageContent(domFixture.pageId), kind)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  test('reads a single DOM window with an unknown revision', async () => {
    const { client } = setup(async () => Response.json({
      ...domFixture,
      lastUpdated: null,
      nodes: [],
      pagination: { offset: 0, limit: 100, total: 0 },
    }))
    await expect(client.getPageContent(domFixture.pageId)).resolves.toEqual({
      pageId: domFixture.pageId, branchId: null, lastUpdated: null, nodes: [], total: 0, truncated: false, nextOffset: null,
    })
  })

  test('pages live CMS items at the live endpoint and forwards the CMS locale', async () => {
    const collectionId = fixture.collection.id
    const cmsLocaleId = fixture.item.cmsLocaleId
    // The test site has no published CMS items. Simulate live rows from its recorded staged item shape.
    const rows = Array.from({ length: 103 }, (_, index) => ({
      ...fixture.item,
      id: `fixture-live-${index}`,
      isDraft: false,
      lastPublished: fixture.item.lastUpdated,
      fieldData: { ...fixture.item.fieldData, name: 'Fixture live title' },
    }))
    const { client, fetchImpl } = setup(async (input) => {
      const { pathname, searchParams } = new URL(input)
      if (pathname !== `/v2/collections/${collectionId}/items/live` || searchParams.get('cmsLocaleId') !== cmsLocaleId) {
        return new Response(null, { status: 404 })
      }
      const offset = Number(searchParams.get('offset'))
      const limit = Number(searchParams.get('limit'))
      return Response.json({ items: rows.slice(offset, offset + limit), pagination: { offset, limit, total: rows.length } })
    })

    await expect(client.listLiveItems(collectionId, { cmsLocaleId, offset: 1, cap: 101 })).resolves.toEqual({
      rows: rows.slice(1, 102), total: 103, truncated: true, nextOffset: 102,
    })
    expect(fetchImpl.mock.calls.map(([input]) => Number(new URL(input).searchParams.get('offset')))).toEqual([1, 101])
  })

  test.each([200, 409])('keeps staged CMS items out of a live list that returns %i', async (status) => {
    const path = `/v2/collections/${fixture.collection.id}/items`
    const { client, fetchImpl } = setup(async (input) => {
      switch (new URL(input).pathname) {
        case path: return Response.json(fixture.items)
        case `${path}/live`: return status === 200
          ? Response.json({ items: [], pagination: { offset: 0, limit: 100, total: 0 } })
          : new Response(null, { status })
        default: return new Response(null, { status: 404 })
      }
    })

    if (status === 200) {
      await expect(client.listLiveItems(fixture.collection.id)).resolves.toEqual({
        rows: [], total: 0, truncated: false, nextOffset: null,
      })
    } else {
      await expectSafeError(client.listLiveItems(fixture.collection.id), 'conflict')
    }
    expect(fetchImpl.mock.calls.map(([input]) => new URL(input).pathname)).toEqual([`${path}/live`])
  })

  test('waits for Retry-After on a throttled GET', async () => {
    vi.useFakeTimers()
    const { client, fetchImpl } = setup(async () => Response.json({ collections: [] }))
    fetchImpl.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '1' } }))

    const result = client.listCollections()
    await vi.advanceTimersByTimeAsync(999)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await expect(result).resolves.toEqual({ rows: [], total: 0, truncated: false, nextOffset: null })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const [url, options] = fetchImpl.mock.calls[1]!
    expect(String(url)).toBe('https://api.webflow.com/v2/sites/test-site/collections')
    expect(new Headers(options?.headers).get('Authorization')).toBe(`Bearer ${TOKEN}`)
  })

  test('stops after two GET retries', async () => {
    vi.useFakeTimers()
    const { client, fetchImpl } = setup(async () => new Response(null, { status: 429, headers: { 'Retry-After': '1' } }))
    const rejected = expect(client.getSite()).rejects.toMatchObject({ kind: 'rate_limited', status: 429 })
    await vi.advanceTimersByTimeAsync(3_000)
    await rejected
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  test.each([
    ['POST', (client: ReturnType<typeof createWebflowClient>) => client.createItem('collection', { fieldData: { name: 'Draft', slug: 'draft' }, isDraft: true })],
    ['PATCH', (client: ReturnType<typeof createWebflowClient>) => client.updateItem('collection', 'item', { fieldData: { name: 'Revised' } })],
    ['PUT', (client: ReturnType<typeof createWebflowClient>) => client.updatePageSettings('page', { seo: { title: 'Revised' } })],
    ['DELETE', (client: ReturnType<typeof createWebflowClient>) => client.deleteLiveItem('collection', 'item')],
  ] as const)('sends a throttled %s exactly once', async (method, mutate) => {
    const { client, fetchImpl } = setup(async () => new Response(null, { status: 429, headers: { 'Retry-After': '1' } }))

    await expect(mutate(client)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 1_000 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ method, redirect: 'error' })
  })

  test.each(['socket reset', 'timeout'] as const)('reports an unknown create outcome after a %s and redacts its cause', async (failure) => {
    const { client, fetchImpl } = setup(async () => {
      const cause = new Error(TOKEN)
      if (failure === 'timeout') throw new DOMException(TOKEN, 'TimeoutError')
      throw new TypeError(TOKEN, { cause })
    })

    await expectSafeError(client.createItem('collection', { fieldData: { name: 'Draft', slug: 'draft' } }), 'unknown_outcome')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  test.each([
    { status: 401, code: 'invalid_credentials', kind: 'auth' },
    { status: 401, code: 'missing_scopes', kind: 'scope' },
    { status: 403, code: TOKEN, kind: 'scope' },
    { status: 404, code: 'item_not_found', kind: 'not_found' },
    { status: 409, code: 'conflict', kind: 'conflict' },
    { status: 400, code: 'validation_error', kind: 'validation' },
    { status: 502, code: TOKEN, kind: 'upstream' },
  ] as const)('maps HTTP $status / $code to $kind without exposing provider diagnostics', async ({ status, code, kind }) => {
    const { client, fetchImpl } = setup(async () => Response.json({ code, message: TOKEN, details: [{ value: TOKEN }] }, { status }))

    await expectSafeError(client.getSite(), kind)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  test.each([408, 500, 502, 504])('reports an ambiguous metadata write after HTTP %i without replay', async status => {
    const { client, fetchImpl } = setup(async () => Response.json({ code: 'missing_scopes', message: TOKEN }, { status }))

    await expectSafeError(client.updatePageSettings('page', { seo: { title: 'Revised' } }), 'unknown_outcome')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  test('treats an unreadable create receipt as ambiguous and does not repeat the write', async () => {
    const { client, fetchImpl } = setup(async () => new Response(TOKEN, { status: 200 }))

    await expectSafeError(client.createItem('collection', { fieldData: { name: 'Draft', slug: 'draft' } }), 'unknown_outcome')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  test('rejects path traversal before it can send a request', async () => {
    const { client, fetchImpl } = setup(async () => new Response(null, { status: 204 }))

    await expectSafeError(client.publishItem('../sites/test-site', 'item'), 'validation')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  test('keeps site-wide publication off the Webflow client', () => {
    const { client } = setup(async () => new Response(null, { status: 204 }))
    expect(Object.keys(client).filter(name => /publish.*site|site.*publish/i.test(name))).toEqual([])
  })

  test('publishes only the specified CMS item and uses the live endpoint to unpublish it', async () => {
    const { client, fetchImpl } = setup(async (_url, init) => init?.method === 'DELETE'
      ? new Response(null, { status: 204 })
      : new Response(null, { status: 409 }))

    await expect(client.publishItem('collection', 'item')).rejects.toMatchObject({ kind: 'conflict' })
    await expect(client.deleteLiveItem('collection', 'item', 'secondary-locale')).resolves.toBeUndefined()
    expect(fetchImpl.mock.calls.map(([url, init]) => [String(url), init?.method, init?.body])).toEqual([
      ['https://api.webflow.com/v2/collections/collection/items/publish', 'POST', '{"itemIds":["item"]}'],
      ['https://api.webflow.com/v2/collections/collection/items/item/live?cmsLocaleId=secondary-locale', 'DELETE', undefined],
    ])
  })

  test.each([
    { cap: undefined, limit: 100, offsets: [0, 100, 200], total: 250, nextOffset: null },
    { cap: 130, limit: 30, offsets: [0, 100], total: 250, nextOffset: 130 },
  ])('reads up to the reported total with a row cap of $cap', async ({ cap, limit: lastLimit, offsets, total, nextOffset }) => {
    // Repeat the recorded draft with unique identities to exercise multiple pages.
    const rows = Array.from({ length: total }, (_, index) => ({ ...fixture.item, id: String(index) }))
    const { client, fetchImpl } = setup(async (input) => {
      const { searchParams } = new URL(input)
      const offset = Number(searchParams.get('offset'))
      const limit = Number(searchParams.get('limit'))
      return Response.json({ items: rows.slice(offset, offset + limit), pagination: { offset, limit, total } })
    })

    await expect(client.listItems('collection', { cap })).resolves.toEqual({
      rows: rows.slice(0, cap ?? total),
      total,
      truncated: nextOffset !== null,
      nextOffset,
    })
    expect(fetchImpl.mock.calls.map(([input]) => Number(new URL(input).searchParams.get('offset')))).toEqual(offsets)
    expect(Number(new URL(fetchImpl.mock.calls.at(-1)![0]).searchParams.get('limit'))).toBe(lastLimit)
  })

  test('refuses to report a complete CMS inventory when provider membership shrinks between pages', async () => {
    const rows = Array.from({ length: 100 }, (_, index) => ({ ...fixture.item, id: String(index) }))
    const { client } = setup(async input => {
      const offset = Number(new URL(input).searchParams.get('offset'))
      return Response.json({ items: offset === 0 ? rows : [], pagination: { offset, limit: 100, total: offset === 0 ? 110 : 100 } })
    })
    await expect(client.listItems('collection')).rejects.toMatchObject({ kind: 'conflict' })
  })

  test('flags an empty page before the reported total as incomplete and stops', async () => {
    const { client, fetchImpl } = setup(async () => Response.json({ items: [], pagination: { offset: 0, limit: 100, total: 250 } }))

    await expect(client.listItems('collection')).resolves.toEqual({ rows: [], total: 250, truncated: true, nextOffset: null })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})

async function expectSafeError(request: Promise<unknown>, kind: WebflowApiError['kind']): Promise<void> {
  const error: unknown = await request.catch((value: unknown) => value)
  expect(error).toBeInstanceOf(WebflowApiError)
  expect(error).toMatchObject({ kind })
  if (!(error instanceof Error)) throw new Error('Expected an Error')
  expect(error.message).not.toContain(TOKEN)
  expect(error.cause).toBeUndefined()
  expect(error.stack).not.toContain(TOKEN)
  expect(JSON.stringify(error)).not.toContain(TOKEN)
}

test.each([null, '86400'])('surfaces long or unspecified throttles without holding the request open (%s)', async delay => {
  vi.useFakeTimers()
  const { client, fetchImpl } = setup(async () => new Response(null, {
    status: 429, headers: delay ? { 'Retry-After': delay } : {},
  }))
  const rejected = expect(client.getSite()).rejects.toMatchObject({
    kind: 'rate_limited', status: 429, ...(delay ? { retryAfterMs: 86_400_000 } : {}),
  })
  await vi.runAllTimersAsync()
  await rejected
  expect(fetchImpl).toHaveBeenCalledTimes(1)
})
