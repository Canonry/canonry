import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WordpressConnectionRecord, WordpressFetch } from '../src/index.js'
import {
  WordpressApiError,
  createPage,
  deploySchemaFromProfile,
  diffPageAcrossEnvironments,
  getLlmsTxt,
  getPageDetail,
  getPageSchema,
  getSchemaStatus,
  runAudit,
  setSeoMeta,
  stripCanonrySchema,
  injectCanonrySchema,
  listActivePlugins,
  updatePageBySlug,
  uploadMedia,
  verifyWordpressConnection,
} from '../src/index.js'

function createConnection(overrides: Partial<WordpressConnectionRecord> = {}): WordpressConnectionRecord {
  return {
    projectName: 'test-project',
    url: 'https://example.com',
    stagingUrl: 'https://staging.example.com',
    username: 'admin',
    appPassword: 'app-pass',
    defaultEnv: 'live',
    createdAt: '2026-03-27T00:00:00Z',
    updatedAt: '2026-03-27T00:00:00Z',
    ...overrides,
  }
}

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  })
}

describe('wordpress client', () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('extracts rendered SEO and schema for a page', async () => {
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/wp-json/wp/v2/plugins')) {
        return jsonResponse([
          { plugin: 'wordpress-seo/wp-seo.php', status: 'active' },
        ])
      }
      if (url.includes('/wp-json/wp/v2/pages?slug=hello-world')) {
        return jsonResponse([
          {
            id: 42,
            slug: 'hello-world',
            status: 'publish',
            link: 'https://example.com/hello-world/',
            modified: '2026-03-27T12:00:00Z',
            title: { rendered: 'Hello World' },
            content: { raw: '<p>Hello world content.</p>' },
            meta: {
              _yoast_wpseo_title: 'SEO Title',
              _yoast_wpseo_metadesc: 'SEO Description',
              _yoast_wpseo_meta_robots_noindex: '0',
            },
          },
        ])
      }
      if (url === 'https://example.com/hello-world/') {
        return new Response(`
          <html>
            <head>
              <title>Hello World SEO</title>
              <meta name="description" content="Rendered description" />
              <meta name="robots" content="index,follow" />
              <script type="application/ld+json">
                {"@context":"https://schema.org","@type":"Article","headline":"Hello World"}
              </script>
            </head>
            <body>Hello</body>
          </html>
        `, { status: 200 })
      }
      throw new Error(`Unhandled URL: ${url}`)
    }

    const detail = await getPageDetail(createConnection(), 'hello-world', 'live')
    expect(detail).toEqual({
      id: 42,
      slug: 'hello-world',
      title: 'Hello World',
      status: 'publish',
      modifiedAt: '2026-03-27T12:00:00Z',
      link: 'https://example.com/hello-world/',
      env: 'live',
      content: '<p>Hello world content.</p>',
      seo: {
        title: 'Hello World SEO',
        description: 'Rendered description',
        noindex: false,
        writable: true,
        writeTargets: ['_yoast_wpseo_title', '_yoast_wpseo_metadesc'],
      },
      schemaBlocks: [{
        type: 'Article',
        json: {
          '@context': 'https://schema.org',
          '@type': 'Article',
          headline: 'Hello World',
        },
      }],
    })
  })

  it('rejects SEO writes when REST meta fields are unavailable', async () => {
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/wp-json/wp/v2/plugins')) {
        return new Response('Not found', { status: 404 })
      }
      if (url.includes('/wp-json/wp/v2/pages?slug=about')) {
        return jsonResponse([
          {
            id: 7,
            slug: 'about',
            status: 'publish',
            link: 'https://example.com/about/',
            modified: '2026-03-27T12:00:00Z',
            title: { rendered: 'About' },
            content: { raw: '<p>About us</p>' },
            meta: {},
          },
        ])
      }
      throw new Error(`Unhandled URL: ${url}`)
    }

    await expect(() => setSeoMeta(createConnection(), 'about', { title: 'New SEO Title' }, 'live')).rejects.toMatchObject({
      name: 'WordpressApiError',
      code: 'UNSUPPORTED',
    } satisfies Partial<WordpressApiError>)
  })

  it('scans paginated schema and audit evidence without refetching each page record or plugin list', async () => {
    const markup = '<script type="application/ld+json">{"@type":"Organization"}</script>'
    const pages = Array.from({ length: 101 }, (_, id) => ({
      id, slug: 'service-' + id, title: { rendered: 'Service ' + id }, status: 'publish',
      link: 'https://staging.example.com/service-' + id + '/',
      content: { raw: id === 100 ? '<!-- canonry:schema:start -->' + markup + '<!-- canonry:schema:end -->' : '<p>Open today</p>' },
      meta: {},
    }))
    const requests: URL[] = []
    const fetchImpl: WordpressFetch = async input => {
      const url = new URL(input)
      requests.push(url)
      if (url.pathname === '/wp-json/wp/v2/plugins') return jsonResponse([])
      if (url.pathname === '/wp-json/wp/v2/pages') {
        const slug = url.searchParams.get('slug')
        if (slug) return jsonResponse(pages.filter(page => page.slug === slug))
        const batch = url.searchParams.get('page') === '1' ? pages.slice(0, 100) : pages.slice(100)
        const fields = url.searchParams.get('_fields')?.split(',')
        return jsonResponse(batch.map(page => Object.fromEntries(Object.entries(page).filter(([key]) => fields?.includes(key)))),
          { headers: { 'x-wp-totalpages': '2' } })
      }
      return new Response('<title>Services</title>' + markup + markup)
    }
    const connection = { ...createConnection(), fetchImpl }
    const status = await getSchemaStatus(connection, 'staging')
    expect(status.pages).toHaveLength(101)
    expect(status.pages[0]?.thirdPartySchemas).toEqual(['Organization', 'Organization'])
    expect(status.pages[100]).toEqual({
      slug: 'service-100', title: 'Service 100', hasCanonrySchema: true,
      canonrySchemas: ['Organization'], thirdPartySchemas: ['Organization'],
    })
    // Two authenticated batches and each public page, with no plugin traffic.
    expect(requests).toHaveLength(103)
    const audit = await runAudit(connection, 'staging')
    expect(audit.pages).toHaveLength(101)
    expect(audit.pages[99]).toMatchObject({ wordCount: 2, schemaPresent: true })
    expect(requests).toHaveLength(207) // One plugin list for the entire audit.
    const single = await getPageSchema(connection, 'service-100', 'staging')
    expect(single.blocks).toHaveLength(2)
    expect(requests).toHaveLength(209)
    expect(new Set(requests.map(url => url.hostname))).toEqual(new Set(['staging.example.com']))
  })

  it('prioritizes audit issues for published thin noindex pages', async () => {
    const cases = [
      {
        status: 'draft', wordCount: 0, content: '', completeMetadata: true,
        issues: [{ slug: 'audit-page', severity: 'low', code: 'thin-content',
          message: 'Page content is thin (0 words; target at least 250).' }],
      },
      {
        status: 'publish', wordCount: 3, content: 'Short copy only.', completeMetadata: false,
        issues: [
          { slug: 'audit-page', severity: 'high', code: 'noindex', message: 'Published page is marked noindex.' },
          { slug: 'audit-page', severity: 'medium', code: 'missing-meta-description', message: 'Rendered meta description is missing.' },
          { slug: 'audit-page', severity: 'medium', code: 'missing-schema', message: 'No JSON-LD schema was detected on the rendered page.' },
          { slug: 'audit-page', severity: 'low', code: 'thin-content', message: 'Page content is thin (3 words; target at least 250).' },
        ],
      },
      {
        status: 'publish', wordCount: 249, content: Array(249).fill('word').join(' '), completeMetadata: true,
        issues: [
          { slug: 'audit-page', severity: 'high', code: 'noindex', message: 'Published page is marked noindex.' },
          { slug: 'audit-page', severity: 'low', code: 'thin-content', message: 'Page content is thin (249 words; target at least 250).' },
        ],
      },
      {
        status: 'publish', wordCount: 250, content: Array(250).fill('word').join(' '), completeMetadata: true,
        issues: [{ slug: 'audit-page', severity: 'high', code: 'noindex', message: 'Published page is marked noindex.' }],
      },
      {
        status: 'draft', wordCount: 249, content: Array(249).fill('word').join(' '), completeMetadata: true,
        issues: [{ slug: 'audit-page', severity: 'low', code: 'thin-content', message: 'Page content is thin (249 words; target at least 250).' }],
      },
      { status: 'draft', wordCount: 250, content: Array(250).fill('word').join(' '), completeMetadata: true, issues: [] },
    ]
    for (const fixture of cases) {
      let pluginFetchCount = 0
      const page = {
        id: 11, slug: 'audit-page', status: fixture.status,
        link: 'https://example.com/audit-page/', modified: '2026-03-27T12:00:00Z',
        title: { rendered: 'Audit Page' }, content: { raw: `<p>${fixture.content}</p>` }, meta: {},
      }
      globalThis.fetch = async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.includes('/wp-json/wp/v2/pages?per_page=100&page=1')) {
          return jsonResponse([page], { headers: { 'x-wp-totalpages': '1' } })
        }
        if (url.includes('/wp-json/wp/v2/plugins')) {
          pluginFetchCount += 1
          return new Response('Not found', { status: 404 })
        }
        if (url.includes('/wp-json/wp/v2/pages?slug=audit-page')) return jsonResponse([page])
        if (url === 'https://example.com/audit-page/') {
          return new Response('<title>Audit Page</title><meta name="robots" content="noindex,follow" />'
            + (fixture.completeMetadata
              ? '<meta name="description" content="Description" /><script type="application/ld+json">{"@type":"WebPage"}</script>'
              : '')
            + `<p>${fixture.content}</p>`, { status: 200 })
        }
        throw new Error(`Unhandled URL: ${url}`)
      }
      const audit = await runAudit(createConnection(), 'live')
      expect(audit).toEqual({
        env: 'live',
        pages: [{
          slug: 'audit-page', title: 'Audit Page', status: fixture.status, wordCount: fixture.wordCount,
          seo: { title: 'Audit Page', description: fixture.completeMetadata ? 'Description' : null,
            noindex: true, writable: false, writeTargets: [] },
          schemaPresent: fixture.completeMetadata, issues: fixture.issues,
        }],
        issues: fixture.issues,
      })
      expect(pluginFetchCount).toBe(1)
    }
  })

  it('computes live vs staging diffs with hashes and snippets', async () => {
    let identical = false
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/wp-json/wp/v2/plugins')) {
        return new Response('Not found', { status: 404 })
      }
      if (url.includes('https://example.com/wp-json/wp/v2/pages?slug=pricing')) {
        return jsonResponse([
          {
            id: 21,
            slug: 'pricing',
            status: 'publish',
            link: 'https://example.com/pricing/',
            modified: '2026-03-27T12:00:00Z',
            title: { rendered: 'Pricing' },
            content: { raw: '<p>Live pricing content</p>' },
            meta: {},
          },
        ])
      }
      if (url.includes('https://staging.example.com/wp-json/wp/v2/pages?slug=pricing')) {
        return jsonResponse([
          {
            id: 22,
            slug: 'pricing',
            status: 'publish',
            link: 'https://staging.example.com/pricing/',
            modified: '2026-03-27T13:00:00Z',
            title: { rendered: identical ? 'Pricing' : 'Pricing Updated' },
            content: { raw: identical ? '<p>Live pricing content</p>' : '<p>Staging pricing content with more detail</p>' },
            meta: {},
          },
        ])
      }
      if (url === 'https://example.com/pricing/') {
        return new Response('<html><head><title>Pricing</title></head><body>Live pricing content</body></html>', { status: 200 })
      }
      if (url === 'https://staging.example.com/pricing/') {
        return new Response(identical
          ? '<html><head><title>Pricing</title></head><body>Live pricing content</body></html>'
          : '<html><head><title>Pricing Updated</title></head><body>Staging pricing content with more detail</body></html>', { status: 200 })
      }
      throw new Error(`Unhandled URL: ${url}`)
    }

    const diff = await diffPageAcrossEnvironments(createConnection(), 'pricing')
    expect(diff.hasDifferences).toBe(true)
    expect(diff.differences).toEqual({
      title: true, slug: false, content: true, seoTitle: true,
      seoDescription: false, noindex: false, schema: false,
    })
    expect(diff.live.contentHash).toBe('71c115369f68c0113e3526b6f9e7840b44e07da5d659f95600a3902e5220a41b')
    expect(diff.staging.contentHash).toBe('9aa626505ebb36b3fe876916499fad3621788e25b97f8b48c65b6d0c2f66595a')
    expect(diff.live.contentSnippet).toBe('Live pricing content')
    expect(diff.staging.contentSnippet).toBe('Staging pricing content with more detail')

    identical = true
    const unchanged = await diffPageAcrossEnvironments(createConnection(), 'pricing')
    expect(unchanged.hasDifferences).toBe(false)
    expect(unchanged.differences).toEqual({
      title: false, slug: false, content: false, seoTitle: false,
      seoDescription: false, noindex: false, schema: false,
    })
    expect([unchanged.live.contentHash, unchanged.staging.contentHash]).toEqual([
      '71c115369f68c0113e3526b6f9e7840b44e07da5d659f95600a3902e5220a41b',
      '71c115369f68c0113e3526b6f9e7840b44e07da5d659f95600a3902e5220a41b',
    ])
    expect([unchanged.live.contentSnippet, unchanged.staging.contentSnippet]).toEqual([
      'Live pricing content', 'Live pricing content',
    ])
  })

  it('verifies connections without requesting edit context', async () => {
    const requestedUrls: string[] = []
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requestedUrls.push(url)
      if (url.includes('/wp-json/wp/v2/users/me?')) {
        return jsonResponse({ id: 1, slug: 'admin' })
      }
      if (url.includes('/wp-json/wp/v2/pages?')) {
        return jsonResponse([], {
          headers: {
            'x-wp-total': '0',
            'x-wp-totalpages': '1',
          },
        })
      }
      if (url === 'https://example.com' || url === 'https://example.com/') {
        return new Response('<meta name="generator" content="WordPress 6.8.1" />', { status: 200 })
      }
      throw new Error(`Unhandled URL: ${url}`)
    }

    await verifyWordpressConnection(createConnection())

    const authRequest = requestedUrls.find((url) => url.includes('/wp-json/wp/v2/users/me?'))
    const pageSummaryRequest = requestedUrls.find((url) => url.includes('/wp-json/wp/v2/pages?'))
    expect(authRequest).toBeTruthy()
    expect(authRequest).not.toContain('context=edit')
    expect(pageSummaryRequest).toBeTruthy()
    expect(pageSummaryRequest).toContain('context=view')
    expect(pageSummaryRequest).not.toContain('context=edit')
  })

  describe('stripCanonrySchema', () => {
    it('removes only canonry-marked schema blocks', () => {
      const content = [
        '<p>Hello</p>',
        '<!-- canonry:schema:start -->',
        '<script type="application/ld+json">{"@type":"Organization"}</script>',
        '<!-- canonry:schema:end -->',
        '<script type="application/ld+json">{"@type":"WebSite"}</script>',
      ].join('\n')

      const result = stripCanonrySchema(content)
      expect(result).not.toContain('canonry:schema:start')
      expect(result).not.toContain('Organization')
      expect(result).toContain('WebSite')
      expect(result).toContain('<p>Hello</p>')
    })

    it('returns content unchanged when no canonry markers present', () => {
      const content = '<p>Hello</p>\n<script type="application/ld+json">{"@type":"WebSite"}</script>'
      expect(stripCanonrySchema(content)).toBe(content)
    })

    it('handles multiple canonry blocks', () => {
      const content = [
        '<!-- canonry:schema:start -->',
        '<script type="application/ld+json">{"@type":"A"}</script>',
        '<!-- canonry:schema:end -->',
        '<p>Middle</p>',
        '<!-- canonry:schema:start -->',
        '<script type="application/ld+json">{"@type":"B"}</script>',
        '<!-- canonry:schema:end -->',
      ].join('\n')

      const result = stripCanonrySchema(content)
      expect(result).not.toContain('@type')
      expect(result).toContain('<p>Middle</p>')
    })
  })

  describe('injectCanonrySchema', () => {
    it('appends marked schema blocks to content', () => {
      const content = '<p>Hello</p>'
      const schemas = [{ '@context': 'https://schema.org', '@type': 'Organization', name: 'Test' }]
      const result = injectCanonrySchema(content, schemas)

      expect(result).toContain('<!-- canonry:schema:start -->')
      expect(result).toContain('<!-- canonry:schema:end -->')
      expect(result).toContain('"@type":"Organization"')
      expect(result).toContain('<p>Hello</p>')
    })

    it('escapes </script> sequences in schema values to prevent XSS', () => {
      const maliciousName = 'evil</script><script>alert(1)</script>'
      const result = injectCanonrySchema('<p>Hello</p>', [{ name: maliciousName }])
      expect(result).not.toContain('</script><script>')
      expect(result.match(/<script type="application\/ld\+json">/g)).toHaveLength(1)
      expect(result.match(/<\/script>/g)).toHaveLength(1)
      expect(result.match(/<!-- canonry:schema:start -->/g)).toHaveLength(1)
      expect(result.match(/<!-- canonry:schema:end -->/g)).toHaveLength(1)
      const block = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(result)
      expect(block).not.toBeNull()
      expect(JSON.parse(block![1]!)).toEqual({ name: 'evil</script><script>alert(1)</script>' })
    })

    it('replaces existing canonry blocks before injecting', () => {
      const content = [
        '<p>Hello</p>',
        '<!-- canonry:schema:start -->',
        '<script type="application/ld+json">{"@type":"OldSchema"}</script>',
        '<!-- canonry:schema:end -->',
      ].join('\n')
      const schemas = [{ '@type': 'NewSchema' }]
      const result = injectCanonrySchema(content, schemas)

      expect(result).not.toContain('OldSchema')
      expect(result).toContain('NewSchema')
      // Only one set of markers
      expect(result.match(/canonry:schema:start/g)?.length).toBe(1)
    })
  })

  it('deploys string, object and ordered FAQ profiles through staging persistence', async () => {
    const pages = [
      { id: 101, slug: 'local', raw: '<p>Local content</p>' },
      { id: 102, slug: 'organization', raw: '<p>Organization content</p>' },
      { id: 103, slug: 'faq', raw: '<p>FAQ content</p>' },
    ]
    const stored = new Map(pages.map(page => [page.slug, page.raw]))
    const requests: Array<{ slug: string; url: string; method: string; authorization: string | null;
      contentType: string | null; body: string | null }> = []
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = init?.method ?? 'GET'
      const parsedUrl = new URL(url)
      const page = method === 'POST'
        ? pages.find(candidate => parsedUrl.pathname === `/wp-json/wp/v2/pages/${candidate.id}`)
        : pages.find(candidate => parsedUrl.searchParams.get('slug') === candidate.slug)
      if (!page || parsedUrl.origin !== 'https://staging.example.com') throw new Error(`Unhandled ${method} ${url}`)
      const headers = new Headers(init?.headers)
      requests.push({ slug: page.slug, url, method, authorization: headers.get('authorization'),
        contentType: headers.get('content-type'), body: typeof init?.body === 'string' ? init.body : null })
      if (method === 'POST') {
        const submitted = JSON.parse(String(init?.body)) as { content: string }
        stored.set(page.slug, submitted.content)
      }
      const record = { id: page.id, slug: page.slug, content: { raw: stored.get(page.slug) } }
      return jsonResponse(method === 'POST' ? record : [record])
    }
    const result = await deploySchemaFromProfile(createConnection({ defaultEnv: 'staging' }), {
      business: { name: 'Test </script> Co', url: 'https://example.com' },
      pages: {
        local: ['LocalBusiness'],
        organization: [{ type: 'Organization' }],
        faq: [{ type: 'FAQPage', faqs: [
          { q: 'Who </script> are you?', a: 'A & B "together".' },
          { q: 'Where?', a: 'Here.' },
        ] }],
      },
    })
    const expectedContents = {
      local: '<p>Local content</p>\n\n<!-- canonry:schema:start -->\n'
        + '<script type="application/ld+json">{"@context":"https://schema.org","@type":"LocalBusiness","name":"Test <\\/script> Co","url":"https://example.com"}</script>\n'
        + '<!-- canonry:schema:end -->',
      organization: '<p>Organization content</p>\n\n<!-- canonry:schema:start -->\n'
        + '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Test <\\/script> Co","url":"https://example.com"}</script>\n'
        + '<!-- canonry:schema:end -->',
      faq: '<p>FAQ content</p>\n\n<!-- canonry:schema:start -->\n'
        + '<script type="application/ld+json">{"@context":"https://schema.org","@type":"FAQPage","name":"Test <\\/script> Co","mainEntity":[{"@type":"Question","name":"Who <\\/script> are you?","acceptedAnswer":{"@type":"Answer","text":"A & B \\"together\\"."}},{"@type":"Question","name":"Where?","acceptedAnswer":{"@type":"Answer","text":"Here."}}]}</script>\n'
        + '<!-- canonry:schema:end -->',
    }
    expect(result).toEqual({ env: 'staging', results: [
      { slug: 'local', status: 'deployed', schemasInjected: ['LocalBusiness'] },
      { slug: 'organization', status: 'deployed', schemasInjected: ['Organization'] },
      { slug: 'faq', status: 'deployed', schemasInjected: ['FAQPage'] },
    ] })
    expect(Object.fromEntries(stored)).toEqual(expectedContents)
    for (const { id, slug } of pages) {
      const getUrl = `https://staging.example.com/wp-json/wp/v2/pages?slug=${slug}&per_page=100&context=edit&status=any&_fields=id,slug,status,link,modified,modified_gmt,title,content,meta,featured_media`
      const content = expectedContents[slug as keyof typeof expectedContents]
      expect(requests.filter(request => request.slug === slug)).toEqual([
        { slug, url: getUrl, method: 'GET', authorization: 'Basic YWRtaW46YXBwLXBhc3M=', contentType: null, body: null },
        { slug, url: `https://staging.example.com/wp-json/wp/v2/pages/${id}`, method: 'POST',
          authorization: 'Basic YWRtaW46YXBwLXBhc3M=', contentType: 'application/json', body: JSON.stringify({ content }) },
        { slug, url: getUrl, method: 'GET', authorization: 'Basic YWRtaW46YXBwLXBhc3M=', contentType: null, body: null },
      ])
    }
    expect(requests).toHaveLength(9)
  })

  it('codes every page whose schema is not live by why: stripped, missing, refused, throttled, down, or unsupported', async () => {
    const ids: Record<string, number> = { ok: 1, stripped: 2 }
    const stored = new Map<string, string>([['ok', '<p>ok</p>'], ['stripped', '<p>stripped</p>']])
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      const method = init?.method ?? 'GET'
      if (method === 'POST') {
        const slug = Object.keys(ids).find(candidate => url.pathname === `/wp-json/wp/v2/pages/${ids[candidate]}`)!
        // WordPress keeps the write for `ok` and strips the <script> tags for `stripped`.
        if (slug === 'ok') stored.set(slug, (JSON.parse(String(init?.body)) as { content: string }).content)
        return jsonResponse({ id: ids[slug], slug, content: { raw: stored.get(slug) } })
      }
      const slug = url.searchParams.get('slug')!
      if (slug === 'missing') return jsonResponse([])
      if (slug === 'locked') return new Response('{"code":"rest_forbidden"}', { status: 403 })
      if (slug === 'throttled') return new Response('Too Many Requests', { status: 429 })
      if (slug === 'down') return new Response('Service Unavailable', { status: 503 })
      return jsonResponse([{ id: ids[slug], slug, content: { raw: stored.get(slug) } }])
    }

    const result = await deploySchemaFromProfile(createConnection(), {
      business: { name: 'Acme', url: 'https://example.com' },
      pages: {
        ok: ['Organization'],
        stripped: ['Organization'],
        missing: ['Organization'],
        locked: ['Organization'],
        throttled: ['Organization'],
        down: ['Organization'],
        unsupported: ['NotASchemaType'],
      },
    })

    expect(result.results.map(entry => [entry.slug, entry.status, entry.code])).toEqual([
      ['ok', 'deployed', undefined],
      ['stripped', 'stripped', 'FORBIDDEN'],
      ['missing', 'skipped', 'NOT_FOUND'],
      ['locked', 'failed', 'FORBIDDEN'],
      ['throttled', 'failed', 'PROVIDER_ERROR'],
      ['down', 'failed', 'PROVIDER_ERROR'],
      ['unsupported', 'failed', 'VALIDATION_ERROR'],
    ])
    expect(result.results.find(entry => entry.slug === 'ok')).not.toHaveProperty('code')
  })

  it('codes a failed page with the host\'s own mapping for the errors its fetch throws', async () => {
    class HostRefusal extends Error {}
    const seen: unknown[] = []
    const result = await deploySchemaFromProfile({
      ...createConnection(),
      fetchImpl: async (url) => {
        if (url.includes('slug=refused')) throw new HostRefusal('refused by the host')
        throw new Error('socket hang up')
      },
      itemErrorCode: (error) => {
        seen.push(error)
        return error instanceof HostRefusal ? 'VALIDATION_ERROR' : 'PROVIDER_ERROR'
      },
    }, { business: { name: 'Acme', url: 'https://example.com' }, pages: { refused: ['Organization'], reset: ['Organization'] } })

    expect(result.results.map(entry => [entry.slug, entry.status, entry.code, entry.error])).toEqual([
      ['refused', 'failed', 'VALIDATION_ERROR', 'refused by the host'],
      ['reset', 'failed', 'PROVIDER_ERROR', 'socket hang up'],
    ])
    expect(seen).toHaveLength(2)
  })

  it('paginates listActivePlugins across multiple pages', async () => {
    const requestedUrls: string[] = []
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requestedUrls.push(url)
      if (url.includes('/wp-json/wp/v2/plugins?per_page=100&page=1')) {
        return jsonResponse(
          Array.from({ length: 100 }, (_, i) => ({ plugin: `plugin-${i}/plugin-${i}.php`, status: 'active' })),
          { headers: { 'x-wp-totalpages': '2' } },
        )
      }
      if (url.includes('/wp-json/wp/v2/plugins?per_page=100&page=2')) {
        return jsonResponse(
          [
            { plugin: 'extra-plugin/extra.php', status: 'active' },
            { plugin: 'inactive-plugin/inactive.php', status: 'inactive' },
          ],
          { headers: { 'x-wp-totalpages': '2' } },
        )
      }
      throw new Error(`Unhandled URL: ${url}`)
    }

    const plugins = await listActivePlugins(createConnection(), 'live')
    expect(plugins).toEqual([
      'extra-plugin/extra.php',
      'plugin-0/plugin-0.php',
      'plugin-1/plugin-1.php',
      'plugin-10/plugin-10.php',
      'plugin-11/plugin-11.php',
      'plugin-12/plugin-12.php',
      'plugin-13/plugin-13.php',
      'plugin-14/plugin-14.php',
      'plugin-15/plugin-15.php',
      'plugin-16/plugin-16.php',
      'plugin-17/plugin-17.php',
      'plugin-18/plugin-18.php',
      'plugin-19/plugin-19.php',
      'plugin-2/plugin-2.php',
      'plugin-20/plugin-20.php',
      'plugin-21/plugin-21.php',
      'plugin-22/plugin-22.php',
      'plugin-23/plugin-23.php',
      'plugin-24/plugin-24.php',
      'plugin-25/plugin-25.php',
      'plugin-26/plugin-26.php',
      'plugin-27/plugin-27.php',
      'plugin-28/plugin-28.php',
      'plugin-29/plugin-29.php',
      'plugin-3/plugin-3.php',
      'plugin-30/plugin-30.php',
      'plugin-31/plugin-31.php',
      'plugin-32/plugin-32.php',
      'plugin-33/plugin-33.php',
      'plugin-34/plugin-34.php',
      'plugin-35/plugin-35.php',
      'plugin-36/plugin-36.php',
      'plugin-37/plugin-37.php',
      'plugin-38/plugin-38.php',
      'plugin-39/plugin-39.php',
      'plugin-4/plugin-4.php',
      'plugin-40/plugin-40.php',
      'plugin-41/plugin-41.php',
      'plugin-42/plugin-42.php',
      'plugin-43/plugin-43.php',
      'plugin-44/plugin-44.php',
      'plugin-45/plugin-45.php',
      'plugin-46/plugin-46.php',
      'plugin-47/plugin-47.php',
      'plugin-48/plugin-48.php',
      'plugin-49/plugin-49.php',
      'plugin-5/plugin-5.php',
      'plugin-50/plugin-50.php',
      'plugin-51/plugin-51.php',
      'plugin-52/plugin-52.php',
      'plugin-53/plugin-53.php',
      'plugin-54/plugin-54.php',
      'plugin-55/plugin-55.php',
      'plugin-56/plugin-56.php',
      'plugin-57/plugin-57.php',
      'plugin-58/plugin-58.php',
      'plugin-59/plugin-59.php',
      'plugin-6/plugin-6.php',
      'plugin-60/plugin-60.php',
      'plugin-61/plugin-61.php',
      'plugin-62/plugin-62.php',
      'plugin-63/plugin-63.php',
      'plugin-64/plugin-64.php',
      'plugin-65/plugin-65.php',
      'plugin-66/plugin-66.php',
      'plugin-67/plugin-67.php',
      'plugin-68/plugin-68.php',
      'plugin-69/plugin-69.php',
      'plugin-7/plugin-7.php',
      'plugin-70/plugin-70.php',
      'plugin-71/plugin-71.php',
      'plugin-72/plugin-72.php',
      'plugin-73/plugin-73.php',
      'plugin-74/plugin-74.php',
      'plugin-75/plugin-75.php',
      'plugin-76/plugin-76.php',
      'plugin-77/plugin-77.php',
      'plugin-78/plugin-78.php',
      'plugin-79/plugin-79.php',
      'plugin-8/plugin-8.php',
      'plugin-80/plugin-80.php',
      'plugin-81/plugin-81.php',
      'plugin-82/plugin-82.php',
      'plugin-83/plugin-83.php',
      'plugin-84/plugin-84.php',
      'plugin-85/plugin-85.php',
      'plugin-86/plugin-86.php',
      'plugin-87/plugin-87.php',
      'plugin-88/plugin-88.php',
      'plugin-89/plugin-89.php',
      'plugin-9/plugin-9.php',
      'plugin-90/plugin-90.php',
      'plugin-91/plugin-91.php',
      'plugin-92/plugin-92.php',
      'plugin-93/plugin-93.php',
      'plugin-94/plugin-94.php',
      'plugin-95/plugin-95.php',
      'plugin-96/plugin-96.php',
      'plugin-97/plugin-97.php',
      'plugin-98/plugin-98.php',
      'plugin-99/plugin-99.php',
    ])
    expect(requestedUrls).toEqual([
      'https://example.com/wp-json/wp/v2/plugins?per_page=100&page=1&_fields=plugin,status',
      'https://example.com/wp-json/wp/v2/plugins?per_page=100&page=2&_fields=plugin,status',
    ])
  })

  it('returns an actionable error message when auth fails on connect', async () => {
    const requestedUrls: string[] = []
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requestedUrls.push(url)
      if (url.includes('/wp-json/wp/v2/users/me?')) {
        return new Response(
          JSON.stringify({
            code: 'rest_not_logged_in',
            message: 'You are not currently logged in.',
            data: { status: 401 },
          }),
          {
            status: 401,
            headers: {
              'content-type': 'application/json',
            },
          },
        )
      }
      throw new Error(`Unhandled URL: ${url}`)
    }

    let failure: unknown
    try {
      await verifyWordpressConnection(createConnection())
    } catch (error) {
      failure = error
    }
    expect(failure).toMatchObject({
      name: 'WordpressApiError', code: 'AUTH_INVALID', statusCode: 401,
      message: 'Authentication failed — the username or application password is incorrect. Verify the app password belongs to the user specified with --user.',
    } satisfies Partial<WordpressApiError>)
    expect(requestedUrls).toEqual(['https://example.com/wp-json/wp/v2/users/me?_fields=id,slug'])
  })

  it('sends every request through the injected fetch, rendered pages and llms.txt included', async () => {
    // A host's egress guard sees only what goes through `fetchImpl`, so a
    // request that falls back to global fetch skips the guard.
    globalThis.fetch = async () => {
      throw new Error('global fetch must not be called when fetchImpl is set')
    }
    const requests: Array<{ url: string; authorization: string | null }> = []
    const fetchImpl: WordpressFetch = async (url, init) => {
      requests.push({ url, authorization: new Headers(init.headers).get('authorization') })
      if (url.includes('/wp-json/wp/v2/users/me?')) return jsonResponse({ id: 1, slug: 'admin' })
      if (url.includes('/wp-json/wp/v2/pages?per_page=1&')) return jsonResponse([], { headers: { 'x-wp-total': '3' } })
      if (url.includes('/wp-json/wp/v2/plugins?')) return jsonResponse([])
      if (url.includes('/wp-json/wp/v2/pages?slug=about')) {
        return jsonResponse([{ id: 7, slug: 'about', status: 'publish', link: 'https://cdn.example.net/about/', content: { raw: 'About' } }])
      }
      if (url === 'https://cdn.example.net/about/') return new Response('<title>About Us</title>')
      if (url === 'https://example.com') return new Response('<meta name="generator" content="WordPress 6.8.1">')
      if (url === 'https://example.com/llms.txt') return new Response('# Example')
      throw new Error(`Unhandled URL: ${url}`)
    }
    const connection = { ...createConnection(), fetchImpl }
    const basic = `Basic ${Buffer.from('admin:app-pass').toString('base64')}`

    expect((await verifyWordpressConnection(connection)).version).toBe('6.8.1')
    expect((await getPageDetail(connection, 'about', 'live', [])).seo.title).toBe('About Us')
    expect((await getLlmsTxt(connection, 'live')).content).toBe('# Example')

    expect(requests).toEqual([
      { url: 'https://example.com/wp-json/wp/v2/users/me?_fields=id,slug', authorization: basic },
      { url: 'https://example.com/wp-json/wp/v2/pages?per_page=1&_fields=id%2Cstatus&context=view', authorization: basic },
      { url: 'https://example.com', authorization: null },
      { url: 'https://example.com/wp-json/wp/v2/pages?slug=about&per_page=100&context=edit&status=any&_fields=id,slug,status,link,modified,modified_gmt,title,content,meta,featured_media', authorization: basic },
      { url: 'https://cdn.example.net/about/', authorization: null },
      { url: 'https://example.com/llms.txt', authorization: null },
    ])
  })

  it('redacts credentials reflected by WordPress before shortening a setup diagnostic', async () => {
    const connection = createConnection({ username: 'site-editor', appPassword: 'sample pass with spaces' })
    const encoded = Buffer.from('site-editor:sample pass with spaces').toString('base64')
    const fetchImpl: WordpressFetch = async (_url, init) => {
      const authorization = new Headers(init.headers).get('authorization')
      expect(authorization).toBe(`Basic ${encoded}`)
      return jsonResponse({
        message: 'Internal Server Error for site-editor with sample pass with spaces',
        headers: { authorization },
        trace: 'The proxy could not contact the application. '.repeat(7) + encoded + ' - retry failed'.repeat(200),
      }, { status: 500 })
    }
    const failure: unknown = await verifyWordpressConnection({ ...connection, fetchImpl }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 500 })
    if (!(failure instanceof WordpressApiError)) throw new Error('Expected the WordPress API diagnostic')
    expect(failure.message).toContain('Internal Server Error')
    for (const value of [connection.username, connection.appPassword, encoded.slice(0, 16)]) {
      expect(failure.message).not.toContain(value)
    }
  })

  it('sets redirect: error, truncates oversized error bodies, and blocks remote-to-loopback page.link SSRF', async () => {
    const seenRedirects: Array<RequestRedirect | undefined> = []
    const requestedUrls: string[] = []
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      seenRedirects.push(init?.redirect)
      requestedUrls.push(url)
      if (url.includes('/wp-json/wp/v2/users/me')) {
        return new Response('X'.repeat(2000), { status: 500 })
      }
      if (url.includes('/wp-json/wp/v2/pages?slug=evil')) {
        return jsonResponse([
          {
            id: 42,
            slug: 'evil',
            status: 'publish',
            link: 'http://127.0.0.1:4100/internal-admin',
            modified: '2026-03-27T12:00:00Z',
            title: { rendered: 'Evil' },
            content: { rendered: '<p>Hi</p>' },
          },
        ])
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    await expect(() => verifyWordpressConnection(createConnection())).rejects.toThrow(/\.\.\.$/)
    expect(seenRedirects[0]).toBe('error')

    const detail = await getPageDetail(createConnection(), 'evil', 'live', [])
    expect(detail.slug).toBe('evil')
    expect(requestedUrls.some(u => u.includes('127.0.0.1'))).toBe(false)
  })

  it('returns the saved draft even when a published page shares its slug and refuses ambiguous edits', async () => {
    const published = { id: 7, slug: 'contact', status: 'publish', content: { raw: '<p>Old address</p>' } }
    const pages = [published]
    const fetchImpl: WordpressFetch = async (url, init) => {
      const { pathname, searchParams } = new URL(url)
      if (pathname === '/wp-json/wp/v2/plugins') return jsonResponse([])
      if (pathname !== '/wp-json/wp/v2/pages') throw new Error(`Unexpected request to ${url}`)
      if (init.method === 'POST') {
        const input = JSON.parse(String(init.body)) as { slug: string; content: string; status: string }
        const saved = { id: 18, slug: input.slug, status: input.status, content: { raw: input.content } }
        pages.push(saved)
        return jsonResponse(saved, { status: 201 })
      }
      const status = searchParams.get('status') ?? 'publish'
      return jsonResponse(pages.filter(page => page.slug === searchParams.get('slug')
        && (status === 'any' || page.status === status)))
    }
    const connection = { ...createConnection(), fetchImpl }
    const draft = await createPage(connection, { title: 'Contact', slug: 'contact', content: '<p>New address</p>' })
    expect(draft).toMatchObject({ id: 18, status: 'draft', content: '<p>New address</p>' })
    await expect(updatePageBySlug(connection, 'contact', { title: 'Contact us' }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 })
    published.slug = 'old-contact'
    expect(await getPageDetail(connection, 'contact')).toEqual(draft)
  })

  it('maps featuredMedia to WordPress featured_media on create/update, reads it back, and rejects invalid ids', async () => {
    const sentBodies: Array<{ url: string; body: unknown }> = []
    let currentFeaturedMedia = 4329

    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = init?.method ?? 'GET'
      if (url.includes('/wp-json/wp/v2/plugins')) return jsonResponse([])
      if (url.includes('/wp-json/wp/v2/pages?slug=contact')) {
        return jsonResponse([
          {
            id: 1306,
            slug: 'contact',
            status: 'publish',
            link: 'https://example.com/contact/',
            modified: '2026-12-05T12:00:00Z',
            title: { rendered: 'Contact' },
            content: { raw: '<p>Contact</p>' },
            featured_media: currentFeaturedMedia,
            meta: {},
          },
        ])
      }
      if (url.endsWith('/wp-json/wp/v2/pages/1306') && method === 'POST') {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        sentBodies.push({ url, body: parsed })
        if (typeof parsed.featured_media === 'number') currentFeaturedMedia = parsed.featured_media
        return jsonResponse({ id: 1306, slug: 'contact', status: 'publish', featured_media: currentFeaturedMedia })
      }
      if (url.endsWith('/wp-json/wp/v2/pages') && method === 'POST') {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        sentBodies.push({ url, body: parsed })
        if (typeof parsed.featured_media === 'number') currentFeaturedMedia = parsed.featured_media
        return jsonResponse({ id: 1306, slug: 'contact', status: 'draft', featured_media: currentFeaturedMedia })
      }
      if (url === 'https://example.com/contact/') {
        return new Response('<html><head><title>Contact</title></head><body>Contact</body></html>', { status: 200 })
      }
      throw new Error(`Unhandled URL: ${method} ${url}`)
    }

    const updated = await updatePageBySlug(createConnection(), 'contact', { featuredMedia: 1964 }, 'live')
    expect(updated.featuredMedia).toBe(1964)
    expect(sentBodies[0]?.body).toEqual({ featured_media: 1964 })

    const cleared = await updatePageBySlug(createConnection(), 'contact', { featuredMedia: 0 }, 'live')
    expect(cleared.featuredMedia).toBe(0)
    expect(sentBodies[1]?.body).toEqual({ featured_media: 0 })

    const created = await createPage(
      createConnection(),
      { title: 'Contact', slug: 'contact', content: '<p>Contact</p>', featuredMedia: 1964 },
      'live',
    )
    expect(created.featuredMedia).toBe(1964)
    expect(sentBodies[2]?.body).toEqual({
      title: 'Contact',
      slug: 'contact',
      content: '<p>Contact</p>',
      status: 'draft',
      featured_media: 1964,
    })

    const withoutFeatured = await updatePageBySlug(createConnection(), 'contact', { title: 'Contact Us' }, 'live')
    expect(withoutFeatured.featuredMedia).toBe(1964)
    expect(sentBodies[3]?.body).toEqual({ title: 'Contact Us' })

    const beforeInvalid = sentBodies.length
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        updatePageBySlug(createConnection(), 'contact', { featuredMedia: bad }, 'live'),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 })
    }
    await expect(
      createPage(
        createConnection(),
        { title: 'Contact', slug: 'contact', content: '<p>Contact</p>', featuredMedia: -1 },
        'live',
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 })
    expect(sentBodies).toHaveLength(beforeInvalid)
  })

  it('uploads validated PNG and JPEG media with FormData, supports alt_text follow-up, and rejects invalid inputs', async () => {
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
    const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
    const webpBytes = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])
    const gifBytes = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00])

    const calls: Array<{ url: string; method: string; headers: Headers; body: BodyInit | null | undefined; redirect: RequestRedirect | undefined }> = []
    let nextId = 500
    let dropAltOnMultipart = false

    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = init?.method ?? 'GET'
      const headers = new Headers(init?.headers)
      calls.push({ url, method, headers, body: init?.body, redirect: init?.redirect })

      if (url === 'https://example.com/wp-json/wp/v2/media' && method === 'POST') {
        expect(init?.body).toBeInstanceOf(FormData)
        const form = init?.body as FormData
        const file = form.get('file') as File
        const id = ++nextId
        const title = form.get('title')
        const altText = dropAltOnMultipart ? '' : (form.get('alt_text') ?? '')
        return jsonResponse({
          id,
          source_url: `https://example.com/wp-content/uploads/2026/12/${file.name}`,
          mime_type: file.type,
          title: { rendered: String(title ?? file.name), raw: String(title ?? file.name) },
          alt_text: String(altText),
          media_details: { width: 1200, height: 630 },
        }, { status: 201 })
      }

      if (url === 'https://example.com/wp-json/wp/v2/media/502' && method === 'POST') {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { alt_text?: string }
        return jsonResponse({
          id: 502,
          source_url: 'https://example.com/wp-content/uploads/2026/12/photo.jpg',
          mime_type: 'image/jpeg',
          title: { raw: 'Clinic Photo' },
          alt_text: parsed.alt_text ?? '',
          media_details: { width: 800, height: 600 },
        })
      }

      throw new Error(`Unhandled URL: ${method} ${url}`)
    }

    // Valid PNG upload: single POST when WP applies alt_text on multipart create.
    const pngResult = await uploadMedia(createConnection(), {
      filename: 'hero.png',
      mimeType: 'image/png',
      data: pngBytes,
      title: 'Hero Image',
      altText: 'Clinic reception desk',
    }, 'live')

    expect(pngResult).toEqual({
      id: 501,
      sourceUrl: 'https://example.com/wp-content/uploads/2026/12/hero.png',
      mimeType: 'image/png',
      title: 'Hero Image',
      altText: 'Clinic reception desk',
      width: 1200,
      height: 630,
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.redirect).toBe('error')
    expect(calls[0]?.headers.get('authorization')).toBe(`Basic ${Buffer.from('admin:app-pass').toString('base64')}`)
    expect(calls[0]?.headers.get('content-type')).toBeNull()
    const sentForm = calls[0]?.body as FormData
    const sentFile = sentForm.get('file') as File
    expect(sentFile.name).toBe('hero.png')
    expect(sentFile.type).toBe('image/png')
    expect(new Uint8Array(await sentFile.arrayBuffer())).toEqual(pngBytes)
    expect(sentForm.get('title')).toBe('Hero Image')
    expect(sentForm.get('alt_text')).toBe('Clinic reception desk')

    // Valid JPEG upload where WP drops alt_text on multipart: issues follow-up POST to /media/502.
    dropAltOnMultipart = true
    const jpegResult = await uploadMedia(createConnection(), {
      filename: 'photo.jpg',
      mimeType: 'image/jpeg',
      data: jpegBytes,
      title: 'Clinic Photo',
      altText: 'Treatment room',
    }, 'live')
    expect(jpegResult).toEqual({
      id: 502,
      sourceUrl: 'https://example.com/wp-content/uploads/2026/12/photo.jpg',
      mimeType: 'image/jpeg',
      title: 'Clinic Photo',
      altText: 'Treatment room',
      width: 800,
      height: 600,
    })
    expect(calls).toHaveLength(3)
    expect(calls[2]?.url).toBe('https://example.com/wp-json/wp/v2/media/502')
    expect(JSON.parse(String(calls[2]?.body))).toEqual({ alt_text: 'Treatment room' })

    // WebP and GIF magic bytes are also accepted.
    dropAltOnMultipart = false
    const webpResult = await uploadMedia(createConnection(), { filename: 'banner.webp', data: webpBytes }, 'live')
    expect(webpResult.mimeType).toBe('image/webp')
    const gifResult = await uploadMedia(createConnection(), { filename: 'anim.gif', data: gifBytes }, 'live')
    expect(gifResult.mimeType).toBe('image/gif')

    // Magic-byte mismatch, bad extension, path traversal, and oversized files refuse BEFORE hitting network.
    const callsBeforeInvalid = calls.length
    await expect(uploadMedia(createConnection(), {
      filename: 'fake.png',
      mimeType: 'image/png',
      data: jpegBytes,
    }, 'live')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 })

    await expect(uploadMedia(createConnection(), {
      filename: 'plain.png',
      mimeType: 'image/png',
      data: new TextEncoder().encode('not an image'),
    }, 'live')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 })

    await expect(uploadMedia(createConnection(), {
      filename: '../escape.png',
      mimeType: 'image/png',
      data: pngBytes,
    }, 'live')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 })

    await expect(uploadMedia(createConnection(), {
      filename: 'shell.php',
      data: pngBytes,
    }, 'live')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 })

    await expect(uploadMedia(createConnection(), {
      filename: 'huge.png',
      mimeType: 'image/png',
      data: new Uint8Array(10 * 1024 * 1024 + 1),
    }, 'live')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 })

    expect(calls).toHaveLength(callsBeforeInvalid)
  })

  it('refuses HTTP 4xx without retrying and fails closed on missing id, bad source_url, or wrong origin', async () => {
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
    let postCount = 0

    globalThis.fetch = async () => {
      postCount += 1
      return new Response(JSON.stringify({ code: 'rest_upload_user_quota_exceeded', message: 'Quota exceeded' }), { status: 400 })
    }
    await expect(uploadMedia(createConnection(), { filename: 'hero.png', data: pngBytes }, 'live')).rejects.toMatchObject({
      code: 'UPSTREAM_ERROR',
      statusCode: 400,
    })
    expect(postCount).toBe(1)

    // Network uncertainty must not auto-retry POST.
    postCount = 0
    globalThis.fetch = async () => {
      postCount += 1
      throw new Error('socket hang up')
    }
    await expect(uploadMedia(createConnection(), { filename: 'hero.png', data: pngBytes }, 'live')).rejects.toThrow('socket hang up')
    expect(postCount).toBe(1)

    const badPayloads = [
      { source_url: 'https://example.com/wp-content/uploads/hero.png', mime_type: 'image/png' }, // missing id
      { id: 0, source_url: 'https://example.com/wp-content/uploads/hero.png', mime_type: 'image/png' }, // non-positive id
      { id: 10, mime_type: 'image/png' }, // missing source_url
      { id: 10, source_url: 'http://example.com/wp-content/uploads/hero.png', mime_type: 'image/png' }, // non-HTTPS downgrade
      { id: 10, source_url: 'https://evil.example/wp-content/uploads/hero.png', mime_type: 'image/png' }, // wrong origin
      { id: 10, source_url: 'https://127.0.0.1/wp-content/uploads/hero.png', mime_type: 'image/png' }, // loopback from remote site
      { id: 10, source_url: 'https://localhost./wp-content/uploads/hero.png', mime_type: 'image/png' }, // trailing-dot loopback
      { id: 10, source_url: 'https://[::ffff:127.0.0.1]/wp-content/uploads/hero.png', mime_type: 'image/png' }, // IPv4-mapped IPv6 loopback
      { id: 10, source_url: 'https://example.com/wp-content/uploads/hero.png', mime_type: 'text/html' }, // non-image mime_type
      { id: 10, source_url: 'https://example.com/wp-content/uploads/hero.png', mime_type: 'image/svg+xml' }, // SVG refused
      { id: 10, source_url: 'https://example.com/wp-content/uploads/hero.png', mime_type: 'image/svg+xml; charset=utf-8' }, // parameterized SVG refused
    ]
    for (const payload of badPayloads) {
      globalThis.fetch = async () => jsonResponse(payload, { status: 201 })
      await expect(uploadMedia(createConnection(), { filename: 'hero.png', data: pngBytes }, 'live')).rejects.toMatchObject({
        code: 'UPSTREAM_ERROR',
        statusCode: 502,
      })
    }
  })

  it('rejects cross-origin redirected response.url, non-default port http->https upgrade, non-JSON 200 HTML, and loopback variants; preserves canonical www redirect and reports alt_text follow-up failure cleanly', async () => {
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
    const jsonResponseAtUrl = (body: unknown, url: string, status = 201): Response => {
      const res = jsonResponse(body, { status })
      Object.defineProperty(res, 'url', { value: url })
      return res
    }

    // Cross-origin redirect must be rejected even when source_url matches the redirected host.
    globalThis.fetch = async () => jsonResponseAtUrl(
      { id: 11, source_url: 'https://evil.example/evil.png', mime_type: 'image/png' },
      'https://evil.example/wp-json/wp/v2/media',
    )
    await expect(uploadMedia(createConnection(), { filename: 'hero.png', data: pngBytes }, 'live')).rejects.toMatchObject({
      code: 'UPSTREAM_ERROR',
      statusCode: 502,
    })

    // Same-site canonical www./apex redirect on default port is allowed.
    globalThis.fetch = async () => jsonResponseAtUrl(
      { id: 12, source_url: 'https://www.example.com/wp-content/uploads/hero.png', mime_type: 'image/png' },
      'https://www.example.com/wp-json/wp/v2/media',
    )
    const canonical = await uploadMedia(createConnection(), { filename: 'hero.png', data: pngBytes }, 'live')
    expect(canonical).toEqual({
      id: 12,
      sourceUrl: 'https://www.example.com/wp-content/uploads/hero.png',
      mimeType: 'image/png',
    })

    // Non-default port http://example.com:8080 must NOT match https://example.com/...
    globalThis.fetch = async () => jsonResponseAtUrl(
      { id: 13, source_url: 'https://example.com/wp-content/uploads/hero.png', mime_type: 'image/png' },
      'http://example.com:8080/wp-json/wp/v2/media',
    )
    await expect(
      uploadMedia(createConnection({ url: 'http://example.com:8080' }), { filename: 'hero.png', data: pngBytes }, 'live'),
    ).rejects.toMatchObject({
      code: 'UPSTREAM_ERROR',
      statusCode: 502,
    })

    // Non-JSON 200 HTML response turns into WordpressApiError(UPSTREAM_ERROR, 502), not raw SyntaxError.
    globalThis.fetch = async () => new Response('<html><body>Maintenance</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    })
    await expect(uploadMedia(createConnection(), { filename: 'hero.png', data: pngBytes }, 'live')).rejects.toMatchObject({
      name: 'WordpressApiError',
      code: 'UPSTREAM_ERROR',
      statusCode: 502,
    })

    // alt_text follow-up failure reports the already-uploaded #id and sourceUrl without re-uploading.
    const postUrls: string[] = []
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (init?.method === 'POST') postUrls.push(url)
      if (url === 'https://example.com/wp-json/wp/v2/media') {
        return jsonResponse({
          id: 99,
          source_url: 'https://example.com/wp-content/uploads/hero.png',
          mime_type: 'image/png',
          alt_text: '',
        }, { status: 201 })
      }
      if (url === 'https://example.com/wp-json/wp/v2/media/99') {
        return new Response('Forbidden', { status: 403 })
      }
      throw new Error(`Unhandled URL: ${url}`)
    }
    await expect(uploadMedia(createConnection(), {
      filename: 'hero.png',
      data: pngBytes,
      altText: 'Clinic exterior',
    }, 'live')).rejects.toMatchObject({
      name: 'WordpressApiError',
      code: 'AUTH_INVALID',
      statusCode: 403,
      message: expect.stringContaining('#99 (https://example.com/wp-content/uploads/hero.png)'),
    })
    expect(postUrls).toEqual([
      'https://example.com/wp-json/wp/v2/media',
      'https://example.com/wp-json/wp/v2/media/99',
    ])

    // IPv4-mapped IPv6 loopback and trailing-dot localhost. are also blocked on remote page.link SSRF.
    const fetchedUrls: string[] = []
    for (const loopbackLink of ['http://[::ffff:127.0.0.1]:4100/secret', 'http://localhost.:4100/secret']) {
      globalThis.fetch = async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        fetchedUrls.push(url)
        if (url.includes('/wp-json/wp/v2/pages?slug=loopback-test')) {
          return jsonResponse([{
            id: 43,
            slug: 'loopback-test',
            status: 'publish',
            link: loopbackLink,
            modified: '2026-12-06T00:00:00Z',
            title: { rendered: 'Loopback Test' },
            content: { rendered: '<p>Hi</p>' },
          }])
        }
        throw new Error(`Unexpected fetch URL: ${url}`)
      }
      const detail = await getPageDetail(createConnection(), 'loopback-test', 'live', [])
      expect(detail.slug).toBe('loopback-test')
    }
    expect(fetchedUrls.some(url => url.includes('4100'))).toBe(false)
  })
})
