import { createWebflowClient, type WebflowConnection, type WebflowItem } from '@canonry/canonry-integration-webflow'
import type { WebflowPublicHtmlDto } from '@canonry/canonry-contracts'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { extractWebflowHtml } from '../src/webflow-seo-extract.js'
import { publishWebflowItem, unpublishWebflowItem } from '../src/webflow-release.js'

const updated = '2026-11-14T12:00:00.000Z'
const collectionId = 'release-collection'
const itemId = 'release-item'
const cmsLocaleId = 'release-locale'
const host = 'disposable.webflow.io'
const oldPath = 'testing-old'
const newPath = 'testing-updated'
const oldBody = 'Original evidence on a CMS page.'
const newBody = 'Revised evidence on a CMS page.'
const name = 'Same title'
const url = (slug: string) => 'https://' + host + '/posts/' + slug
const fieldData = (slug: string, body: string) => ({ name, slug, 'post-body': '<p>' + body + '</p>' })

function harness(options: { robotsHeader?: string; archived?: boolean; publicBodies?: string[]; stagedBody?: string; losePublishReceipt?: boolean; liveFault?: 'old-publication-time' | 'different-content'; advanceLiveUpdated?: boolean; oldSlug?: string; oldTitle?: string; publicTitle?: string; initiallyAbsent?: boolean; absentStatus?: 404 | 409; publishTime?: string } = {}) {
  const requests: { method: string | undefined; path: string; query: string; body: unknown }[] = []
  const itemPath = '/v2/collections/' + collectionId + '/items/' + itemId
  let staged = {
    id: itemId, cmsLocaleId, isArchived: options.archived ?? false, isDraft: true, lastUpdated: updated,
    createdOn: '2026-11-01T00:00:00.000Z', lastPublished: '2026-11-01T00:00:00.000Z', fieldData: fieldData(newPath, options.stagedBody ?? newBody),
  }
  let live: typeof staged | null = options.initiallyAbsent ? null : {
    ...staged, isDraft: false, lastUpdated: '2026-11-01T00:00:00.000Z',
    fieldData: { ...fieldData(options.oldSlug ?? newPath, oldBody), name: options.oldTitle ?? name },
  }
  const fetchImpl: WebflowConnection['fetchImpl'] = async (input, init) => {
    const target = new URL(input)
    const method = init?.method
    requests.push({ method, path: target.pathname, query: target.search, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null })
    if (method === 'GET' && target.pathname === itemPath) return Response.json(staged)
    if (target.pathname === itemPath + '/live' && method === 'GET') {
      return live ? Response.json(live) : new Response(null, { status: options.absentStatus ?? 404 })
    }
    if (target.pathname === '/v2/collections/' + collectionId + '/items/publish' && method === 'POST') {
      const now = options.publishTime ?? new Date().toISOString()
      live = {
        ...staged, isDraft: false,
        lastPublished: options.liveFault === 'old-publication-time' ? '2026-11-01T00:00:00.000Z' : now,
        lastUpdated: options.advanceLiveUpdated ? now : staged.lastUpdated,
        fieldData: options.liveFault === 'different-content' ? fieldData(newPath, oldBody) : staged.fieldData,
      }
      if (options.losePublishReceipt) throw new TypeError('response disconnected')
      return Response.json({ publishedItemIds: [itemId] }, { status: 202 })
    }
    if (target.pathname === itemPath + '/live' && method === 'DELETE') {
      live = null
      staged = { ...staged, isDraft: true }
      return new Response(null, { status: 204 })
    }
    return new Response(null, { status: 404 })
  }
  const client = createWebflowClient({ siteId: 'disposable', token: 'fake-test-token', fetchImpl })
  const bodies = [...options.publicBodies ?? [newBody]]
  const readPublic = vi.fn(async (target: string): Promise<WebflowPublicHtmlDto> => {
    const body = bodies.shift() ?? newBody
    const finalUrl = target + '/'
    const html = '<title>' + (options.publicTitle ?? name) + '</title><link rel="canonical" href="' + target
      + '"><h1>Article</h1><main><p>' + body + '</p></main><script type="application/ld+json">{"@type":"Article"}</script>'
    return {
      ...extractWebflowHtml(html, new URL(finalUrl), new Set([host]), 'hash', options.robotsHeader ?? 'noindex'),
      transport: { status: 200, state: 'available', coverage: 'complete', source: 'server-html',
        observedAt: new Date().toISOString(), requestedUrl: target, finalUrl, contentType: 'text/html',
        contentHash: 'hash', redirects: [{ from: target, to: finalUrl, status: 301 }] },
      findings: [],
    }
  })
  const args = {
    client, collectionId, itemId, cmsLocaleId, requestLocale: cmsLocaleId, beforeWrite: () => {},
    expectedUpdated: updated, titleField: 'name', bodyField: 'post-body',
    address: (item: WebflowItem) => url(String(item.fieldData.slug)),
    readPublic,
  }
  return { client, args, requests, itemPath, readPublic }
}

afterEach(() => vi.useRealTimers())

describe('single Webflow CMS item release', () => {
  test.each(['stale revision', 'archived item'] as const)('rejects a %s before any provider write', async (reason) => {
    const { args, requests } = harness({ archived: reason === 'archived item' })
    await expect(publishWebflowItem({
      ...args, expectedUpdated: reason === 'stale revision' ? '2026-11-12T14:15:00.000Z' : updated,
    })).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(requests.filter(request => request.method !== 'GET')).toEqual([])
  })

  test('publishes one locale and uses only public reads to recheck a stale body with the same title', async () => {
    vi.useFakeTimers()
    const { args, requests, readPublic } = harness({ publicBodies: [oldBody, newBody], oldSlug: oldPath })
    const result = publishWebflowItem(args)
    await vi.runAllTimersAsync()

    await expect(result).resolves.toMatchObject({
      submission: 'accepted', published: true, served: true, cmsLocaleId,
      previous: { url: url(oldPath), lastUpdated: '2026-11-01T00:00:00.000Z' },
      current: { url: url(newPath), lastUpdated: updated },
      url: url(newPath), previousUrlState: 'unresolved',
      public: { attempts: 2, status: 200, finalUrl: url(newPath) + '/', title: name, titleMatches: true, bodyMatches: true,
        indexDirective: 'noindex', crawlability: 'unverified', indexing: 'unverified', canonical: [url(newPath)],
        schema: [{ state: 'valid', types: ['Article'] }], redirects: [{ status: 301 }] },
    })
    expect(readPublic.mock.calls.map(([target]) => target)).toEqual([url(newPath), url(newPath)])
    expect(requests.filter(request => request.method !== 'GET')).toEqual([{
      method: 'POST', path: '/v2/collections/release-collection/items/publish', query: '',
      body: { items: [{ id: itemId, cmsLocaleIds: [cmsLocaleId] }] },
    }])
  })

  test.each([
    ['googlebot: noindex, nofollow', 'unspecified'],
    ['index, bingbot: noindex', 'index'],
    ['noindex, googlebot: index', 'noindex'],
  ])('keeps crawler-specific rules separate from the page directive for %s', async (robotsHeader, indexDirective) => {
    const { args } = harness({ robotsHeader })
    const result = await publishWebflowItem(args)
    expect(result.public).toMatchObject({
      robots: [{ name: 'x-robots-tag', value: robotsHeader }],
      indexDirective,
    })
  })

  test('verifies public delivery when an edit intentionally retains the previous body', async () => {
    vi.useFakeTimers()
    const appendedBody = oldBody + ' A new paragraph adds supporting detail.'
    const { args, requests } = harness({ stagedBody: appendedBody, publicBodies: [oldBody, appendedBody] })
    const result = publishWebflowItem(args)
    await vi.runAllTimersAsync()

    await expect(result).resolves.toMatchObject({
      published: true, served: true, public: { attempts: 2, titleMatches: true, bodyMatches: true },
    })
    expect(requests.filter(request => request.method === 'POST')).toHaveLength(1)
  })

  test.each([
    { stale: 'longer previous title', opts: { oldTitle: name + ' for beginners', publicTitle: name + ' for beginners | Blog',
      stagedBody: oldBody, publicBodies: [oldBody, oldBody] }, titleMatches: false, bodyMatches: true },
    { stale: 'title', opts: { publicTitle: 'Old title' }, titleMatches: false, bodyMatches: true },
    { stale: 'body', opts: { publicBodies: [oldBody, oldBody] }, titleMatches: true, bodyMatches: false },
  ])('separates permanently stale public $stale from API publication', async ({ opts, titleMatches, bodyMatches }) => {
    vi.useFakeTimers()
    const { args, requests } = harness(opts)
    const result = publishWebflowItem(args)
    await vi.runAllTimersAsync()

    await expect(result).resolves.toMatchObject({ published: true, served: false,
      public: { status: 200, titleMatches, bodyMatches, attempts: 2 } })
    expect(requests.filter(request => request.method === 'POST')).toHaveLength(1)
  })

  test.each(['old-publication-time', 'different-content'] as const)('requires the reviewed live revision despite an accepted provider response with %s', async (liveFault) => {
    vi.useFakeTimers()
    const { args, requests, readPublic } = harness({ liveFault, advanceLiveUpdated: true })
    const result = publishWebflowItem(args)
    await vi.runAllTimersAsync()

    await expect(result).resolves.toMatchObject({ submission: 'accepted', published: false, served: false })
    expect(readPublic).not.toHaveBeenCalled()
    expect(requests.filter(request => request.method === 'POST')).toHaveLength(1)
  })

  test('publishes the first live revision when Webflow reports 409 before release', async () => {
    const { args, requests } = harness({ initiallyAbsent: true, absentStatus: 409 })
    await expect(publishWebflowItem(args)).resolves.toMatchObject({
      submission: 'accepted', published: true, served: true, previous: null, current: { itemId },
    })
    expect(requests.filter(request => request.method === 'POST')).toHaveLength(1)
  })

  test('verifies publication using the provider clock when the local clock is ahead', async () => {
    vi.useFakeTimers()
    vi.setSystemTime('2026-11-14T12:05:00.000Z')
    const { args, requests } = harness({ publishTime: '2026-11-14T12:00:01.000Z' })
    const result = publishWebflowItem(args)
    await vi.runAllTimersAsync()

    await expect(result).resolves.toMatchObject({
      submission: 'accepted', published: true, served: true, current: { lastPublished: '2026-11-14T12:00:01.000Z' },
    })
    expect(requests.filter(request => request.method !== 'GET')).toHaveLength(1)
  })

  test('confirms matching reviewed content when Webflow advances the live update timestamp on publish', async () => {
    const { args, requests } = harness({ advanceLiveUpdated: true })
    const receipt = await publishWebflowItem(args)
    expect(receipt).toMatchObject({ submission: 'accepted', published: true, served: true })
    expect(receipt.current?.lastUpdated).toBe(receipt.current?.lastPublished)
    expect(receipt.current?.lastUpdated).not.toBe(updated)
    expect(requests.filter(request => request.method === 'POST')).toHaveLength(1)
  })

  test('resolves an ambiguous write from live read-back without posting again', async () => {
    const { args, requests } = harness({ losePublishReceipt: true })
    await expect(publishWebflowItem(args)).resolves.toMatchObject({ submission: 'unknown', published: true, served: true })
    expect(requests.filter(request => request.method === 'POST')).toHaveLength(1)
  })

  test('leaves an already unpublished item unchanged when the live read returns 409', async () => {
    const { args, requests } = harness({ initiallyAbsent: true, absentStatus: 409 })
    await expect(unpublishWebflowItem(args)).resolves.toMatchObject({
      submission: 'already-absent', unpublished: true, staged: { itemId }, current: null,
    })
    expect(requests.every(request => request.method === 'GET')).toBe(true)
  })

  test('removes just the live item and verifies that the staged item is retained', async () => {
    const { client, args, requests, itemPath } = harness({ absentStatus: 409 })
    await expect(unpublishWebflowItem(args)).resolves.toMatchObject({
      submission: 'accepted', unpublished: true, staged: { itemId, cmsLocaleId, lastUpdated: updated },
    })
    await expect(client.getLiveItem(collectionId, itemId, cmsLocaleId)).rejects.toMatchObject({ kind: 'conflict' })
    await expect(client.getItem(collectionId, itemId, cmsLocaleId)).resolves.toMatchObject({ id: itemId, fieldData: fieldData(newPath, newBody) })
    expect(requests.filter(request => request.method !== 'GET')).toEqual([{
      method: 'DELETE', path: itemPath + '/live', query: '?cmsLocaleId=' + cmsLocaleId, body: null,
    }])
  })
})
