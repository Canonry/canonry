import { afterEach, expect, test, vi } from 'vitest'
import * as publicHtmlReader from '../src/webflow-seo-html.js'
import { webflowMetaRequestSchema } from '@canonry/canonry-contracts'
import { createWebflowClient } from '@canonry/canonry-integration-webflow'
import { editWebflowPageMetadata } from '../src/webflow-page-meta.js'

afterEach(() => { vi.restoreAllMocks() })

const timestamp = '2026-12-01T00:00:00.000Z'
const site = {
  id: 'site', customDomains: [{ id: 'domain', url: 'public.example.test' }],
  locales: { primary: { id: 'default' }, secondary: [{ id: 'fr', subdirectory: 'fr', enabled: true }] },
}
const original = {
  localeId: undefined as string | undefined, id: 'one', siteId: 'site', title: 'My page', slug: 'one', publishedPath: '/one',
  seo: { title: 'Separate SEO title', description: 'Old configured description' },
  openGraph: { title: 'Inherited title', titleCopied: true, description: 'Explicit OG override', descriptionCopied: false, imageUrl: 'https://public.example.test/image' },
  lastUpdated: timestamp,
}
const publicHtml = {
  transport: { source: 'server-html', state: 'available', coverage: 'complete', status: 200, observedAt: timestamp, finalUrl: 'https://public.example.test/one' },
  metadata: [{ kind: 'description', name: 'description', value: 'Earlier public description' }],
}

function harness(ignoreUpdate = false, providerSite: { id: string; customDomains: typeof site.customDomains; locales: typeof site.locales | null } = site, page = original) {
  vi.spyOn(publicHtmlReader, 'readWebflowPublicHtml').mockImplementation(async () => publicHtml as Awaited<ReturnType<typeof publicHtmlReader.readWebflowPublicHtml>>)
  const requests: Array<{ method: string; path: string; locale: string | null; body: unknown }> = []
  const pages = new Map([['one', page], ['two', { ...original, id: 'two', slug: 'two', publishedPath: '/two' }], ['template', { ...original, id: 'template', slug: 'template', collectionId: 'collection' }]])
  const client = createWebflowClient({ siteId: 'site', token: 'test-token', fetchImpl: async (input, init) => {
    const url = new URL(input)
    const body = init.body ? JSON.parse(String(init.body)) : null
    requests.push({ method: init.method ?? 'GET', path: url.pathname, locale: url.searchParams.get('localeId'), body })
    if (url.pathname.endsWith('/sites/site')) return Response.json(providerSite)
    if (url.pathname.endsWith('/sites/site/pages')) return Response.json({ pages: [...pages.values()], pagination: { total: 3, offset: 0, limit: 100 } })
    const page = pages.get(url.pathname.split('/').at(-1)!)
    if (!page) return new Response(null, { status: 404 })
    if (init.method === 'PUT' && !ignoreUpdate) pages.set(page.id, { ...page, ...body, openGraph: { ...page.openGraph, ...body.openGraph } })
    const localeId = url.searchParams.get('localeId')
    return Response.json({ ...pages.get(page.id), ...(localeId ? { localeId } : {}) })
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

test('updates a non-localized primary page that returns case-varied site and legacy locale identifiers', async () => {
  const { run, requests } = harness(false, { ...site, id: 'SITE', locales: null },
    { ...original, siteId: 'SITE', localeId: 'legacy-default' })
  const receipt = await run(false, [{ page: 'one', description: 'New description' }])
  expect(receipt.rows[0]).toMatchObject({ status: 'updated', locale: 'primary', after: { description: 'New description' } })
  expect(requests.filter(request => request.method === 'PUT')).toMatchObject([{ locale: null }])
})

test('accepts an offset revision expressed as the same instant as the provider timestamp', async () => {
  const { run } = harness()
  const { pages } = webflowMetaRequestSchema.parse({ pages: [
    { page: 'one', description: 'New description', expectedLastUpdated: '2026-11-30T19:00:00.000-05:00' },
  ] })
  const receipt = await run(false, pages)
  expect(receipt.rows[0]).toMatchObject({ status: 'updated', after: { description: 'New description' } })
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
