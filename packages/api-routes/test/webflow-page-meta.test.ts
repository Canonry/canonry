import { expect, test, vi } from 'vitest'
import { createWebflowClient } from '@canonry/canonry-integration-webflow'
import { editWebflowPageMetadata } from '../src/webflow-page-meta.js'
import { readWebflowPublicHtml } from '../src/webflow-seo-html.js'

vi.mock('../src/webflow-seo-html.js', () => ({ readWebflowPublicHtml: vi.fn() }))

const timestamp = '2026-12-01T00:00:00.000Z'
const site = {
  id: 'site', customDomains: [{ id: 'domain', url: 'public.example.test' }],
  locales: { primary: { id: 'default' }, secondary: [{ id: 'fr', subdirectory: 'fr', enabled: true }] },
}
const original = {
  id: 'one', siteId: 'site', title: 'My page', slug: 'one', publishedPath: '/one',
  seo: { title: 'Separate SEO title', description: 'Old configured description' },
  openGraph: { title: 'Inherited title', titleCopied: true, description: 'Explicit OG override', descriptionCopied: false, imageUrl: 'https://public.example.test/image' },
  lastUpdated: timestamp,
}
const publicHtml = {
  transport: { source: 'server-html', state: 'available', coverage: 'complete', status: 200, observedAt: timestamp, finalUrl: 'https://public.example.test/one' },
  metadata: [{ kind: 'description', name: 'description', value: 'Earlier public description' }],
}

function harness(ignoreUpdate = false) {
  vi.mocked(readWebflowPublicHtml).mockImplementation(async () => publicHtml as Awaited<ReturnType<typeof readWebflowPublicHtml>>)
  const requests: Array<{ method: string; path: string; locale: string | null; body: unknown }> = []
  const pages = new Map([['one', original], ['two', { ...original, id: 'two', slug: 'two', publishedPath: '/two' }], ['template', { ...original, id: 'template', slug: 'template', collectionId: 'collection' }]])
  const client = createWebflowClient({ siteId: 'site', token: 'test-token', fetchImpl: async (input, init) => {
    const url = new URL(input)
    const body = init.body ? JSON.parse(String(init.body)) : null
    requests.push({ method: init.method ?? 'GET', path: url.pathname, locale: url.searchParams.get('localeId'), body })
    if (url.pathname.endsWith('/sites/site')) return Response.json(site)
    if (url.pathname.endsWith('/sites/site/pages')) return Response.json({ pages: [...pages.values()], pagination: { total: 3, offset: 0, limit: 100 } })
    const page = pages.get(url.pathname.split('/').at(-1)!)
    if (!page) return new Response(null, { status: 404 })
    if (init.method === 'PUT' && !ignoreUpdate) pages.set(page.id, { ...page, ...body, openGraph: { ...page.openGraph, ...body.openGraph } })
    return Response.json(pages.get(page.id))
  } })
  return { requests, run: (dryRun: boolean, pages: Parameters<typeof editWebflowPageMetadata>[0]['pages']) =>
    editWebflowPageMetadata({ client, siteId: 'site', token: 'test-token', pages, dryRun, assertCurrent() {}, onWrite() {} }) }
}

test('previews configured values and leaves a stale public observation separate', async () => {
  const { run, requests } = harness()
  const receipt = await run(true, [{ page: 'one', localeId: 'default', description: 'New description' }])
  expect(receipt.rows[0]).toMatchObject({
    status: 'preview', locale: 'primary', before: { description: 'Old configured description', ogTitleCopied: true },
    proposed: { description: 'New description' }, after: null,
    publicMetadata: { declarations: [{ value: 'Earlier public description' }] },
  })
  expect(requests.every(request => request.method === 'GET' && request.locale === null)).toBe(true)
})

test('continues across unknown pages, preserves overrides and reports an ignored template slug', async () => {
  const { run, requests } = harness()
  const receipt = await run(false, [
    { page: 'one', description: 'New description' }, { page: 'unknown', description: 'Missing' },
    { page: 'two', localeId: 'fr', ogTitle: 'French override' }, { page: 'template', slug: 'new-slug' },
  ])
  expect(receipt.rows.map(row => row.status)).toEqual(['updated', 'not_found', 'updated', 'ignored'])
  expect(receipt.rows[3]?.ignoredFields).toEqual(['slug'])
  expect(receipt.rows[0]?.after).toMatchObject({ seoTitle: 'Separate SEO title', ogTitleCopied: true, ogDescription: 'Explicit OG override' })
  expect(requests.filter(request => request.method === 'PUT').map(({ locale, body }) => ({ locale, body }))).toEqual([
    { locale: null, body: { seo: { title: 'Separate SEO title', description: 'New description' } } },
    { locale: 'fr', body: { openGraph: { title: 'French override', titleCopied: false, description: 'Explicit OG override', descriptionCopied: false } } },
  ])
})

test('fails a page when configured read-back cannot verify the new description', async () => {
  const { run } = harness(true)
  const receipt = await run(false, [{ page: 'one', description: 'New description' }])
  expect(receipt.rows[0]).toMatchObject({ status: 'unverified', mismatchedFields: ['description'], after: { description: 'Old configured description' } })
})

test('refuses metadata containing the current site token without forwarding or echoing it', async () => {
  const { run, requests } = harness()
  const result = await run(false, [{ page: 'one', description: 'test-token' }])
  expect(result.rows[0]?.status).toBe('refused')
  expect(JSON.stringify(result)).not.toContain('test-token')
  expect(requests.some(request => request.method === 'PUT')).toBe(false)
})
