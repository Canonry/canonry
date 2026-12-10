import type { NativeDispatchCase } from '../mcp-dispatch-fixture.js'

const project = 'acme'
const env = 'staging'
const slug = 'services'
const page = { id: 25, slug, title: 'Services', status: 'draft' }
const block = { type: 'Service', json: { '@type': 'Service', name: 'Consulting' } }
const detail = {
  ...page, env, content: '<p>Advisory services</p>', featuredMedia: 0,
  seo: { title: 'Consulting', description: null, noindex: false }, schemaBlocks: [block],
}
const diff = { ...detail, contentHash: 'abc', contentSnippet: 'Advisory services' }
const manual = { manualRequired: true, targetUrl: 'https://staging.example.org/', content: '# Services', nextSteps: ['Review the file'] }
const profile = { business: { name: 'Acme' }, pages: { services: ['Service'] } }

function read(
  name: string, path: string, query: NativeDispatchCase['requests'][number]['query'], response: unknown,
): NativeDispatchCase {
  return {
    caseId: 'wordpress-' + name, tool: 'canonry_wordpress_' + name, channel: 'mcp', input: { project, ...Object.fromEntries(query) },
    requests: [{ method: 'GET', path: '/native-mcp/api/v1/projects/acme/wordpress/' + path, query, body: null, status: 200, response }],
    expectedText: response, expectedStructured: response,
  }
}

function post(
  name: string, path: string, body: Record<string, unknown> | null, response: unknown,
  options: { manual?: boolean; method?: 'PUT' | 'DELETE' } = {},
): NativeDispatchCase {
  const receipt = options.method === 'DELETE' ? { project, disconnected: true } : response
  return {
    caseId: 'wordpress-' + name, tool: 'canonry_wordpress_' + name, channel: 'mcp',
    input: { project, ...body, ...(!options.manual ? { confirm: true } : {}) },
    requests: [{
      method: options.method ?? 'POST', path: '/native-mcp/api/v1/projects/acme/wordpress/' + path,
      query: [], body, status: options.method === 'DELETE' ? 204 : 200, response,
    }],
    expectedText: receipt, expectedStructured: receipt,
  }
}

export const wordpressDispatch: readonly NativeDispatchCase[] = [
  read('status', 'status', [], { connected: true, projectName: project, defaultEnv: env, live: null, staging: { url: manual.targetUrl, reachable: true } }),
  read('pages', 'pages', [['env', env]], { env, pages: [page] }),
  read('page', 'page', [['env', env], ['slug', slug]], detail),
  read('schema', 'schema', [['env', env], ['slug', slug]], { env, slug, blocks: [block] }),
  read('schema_status', 'schema/status', [['env', env]], {
    env, pages: [{ slug, title: page.title, canonrySchemas: ['Service'], thirdPartySchemas: [], hasCanonrySchema: true }],
  }),
  read('llms_txt', 'llms-txt', [['env', env]], { env, url: manual.targetUrl + 'llms.txt', content: null }),
  read('audit', 'audit', [['env', env]], { env, pages: [], issues: [] }),
  read('diff', 'diff', [['slug', slug]], {
    slug, live: { ...diff, env: 'live' }, staging: diff, hasDifferences: false,
    differences: { title: false, slug: false, content: false, seoTitle: false, seoDescription: false, noindex: false, schema: false },
  }),
  read('staging_status', 'staging/status', [], {
    stagingConfigured: true, stagingUrl: manual.targetUrl, wpStagingActive: true, adminUrl: 'https://example.org/wp-admin/',
  }),
  post('disconnect', 'disconnect', null, null, { method: 'DELETE' }),
  post('upload_media', 'media', {
    env, filename: 'logo.gif', mimeType: 'image/gif', dataBase64: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', altText: 'Acme logo',
  }, { id: 7, sourceUrl: manual.targetUrl + 'logo.gif', mimeType: 'image/gif' }),
  post('create_page', 'pages', { env, slug, title: page.title, content: detail.content, status: 'draft' }, detail),
  post('update_page', 'page', { env, currentSlug: 'services-old', slug, featuredMedia: 0 }, detail, { method: 'PUT' }),
  post('set_meta', 'page/meta', { env, slug, noindex: false, title: 'Consulting' }, detail),
  post('bulk_set_meta', 'pages/meta/bulk', { env, entries: [{ slug, title: 'Consulting' }, { slug: 'about', noindex: true }] }, {
    env, strategy: 'plugin', results: [{ slug, status: 'applied' }, { slug: 'about', status: 'skipped', error: 'Page unavailable' }],
  }),
  post('schema_deploy', 'schema/deploy', { env, profile }, { env, results: [{ slug, status: 'stripped', code: 'FORBIDDEN', manualAssist: manual }] }),
  post('schema_manual', 'schema/manual', { env, slug, type: 'Service', json: JSON.stringify(block.json) }, manual, { manual: true }),
  post('llms_txt_manual', 'llms-txt/manual', { env, content: '# Services' }, manual, { manual: true }),
  post('staging_push', 'staging/push', null, manual, { manual: true }),
]
