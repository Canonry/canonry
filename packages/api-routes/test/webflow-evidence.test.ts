import { describe, expect, it } from 'vitest'
import { createWebflowClient, type WebflowCollection, type WebflowItem, type WebflowSite } from '@canonry/canonry-integration-webflow'
import { readWebflowReferences, webflowContext, webflowIdentity, webflowRevision, webflowUrl, webflowWindow } from '../src/webflow-evidence.js'

const site: WebflowSite = {
  id: 'site', shortName: 'test-site',
  customDomains: [{ id: 'd', url: 'www.example.com' }],
  locales: { primary: { id: 'en', cmsLocaleId: 'cms-en', subdirectory: 'en' },
    secondary: [{ id: 'fr', cmsLocaleId: 'cms-fr', subdirectory: 'fr' }] },
}

describe('Webflow URL evidence', () => {
  it('uses the published template path, resolves a nested folder, and distinguishes locale identities', () => {
    const primary = webflowContext(site)
    const french = webflowContext(site, 'cms-fr')
    expect(french).toMatchObject({ localeId: 'fr', cmsLocaleId: 'cms-fr', prefix: 'fr' })
    expect(webflowUrl(primary, { id: 'home', slug: null, publishedPath: '/' }, [])).toEqual({
      url: 'https://www.example.com/', urlState: 'candidate',
    })
    const template = { id: 't', slug: 'detail_blog', publishedPath: '/fr/news/blog', collectionId: 'blog' }
    expect(webflowUrl(french, template, [], 'read')).toEqual({ url: 'https://www.example.com/fr/news/blog/read', urlState: 'candidate' })
    const child = { id: 'child', slug: 'read', parentId: 'folder' }
    expect(webflowUrl(french, child, [{ id: 'folder', slug: 'news' }]).url).toBe('https://www.example.com/fr/news/read')
    expect(webflowUrl(french, child, [{ id: 'folder', slug: 'news', parentId: 'folder' }]).url).toBeNull()
    expect(webflowIdentity('p', 's', 'page', 'child', 'fr')).not.toBe(webflowIdentity('p', 's', 'page', 'child', 'en'))
    expect(() => webflowContext(site, 'unavailable')).toThrow()
  })

  it('keeps domain choice explicit and excludes unsafe paths, drafts, templates and utility pages', () => {
    const several = { ...site, customDomains: [...site.customDomains!, { id: 'other', url: 'https://example.com/' }] }
    expect(webflowContext(several)).toMatchObject({ host: null, hostState: 'ambiguous' })
    expect(webflowContext({ ...site, customDomains: [] }).host).toBeNull()
    expect(() => webflowContext(site, undefined, 'example.com')).toThrow()
    const explicit = webflowContext(several, 'en', 'test-site.webflow.io')
    expect(webflowUrl(explicit, { id: 'p', slug: 'test' }, []).url).toBe('https://test-site.webflow.io/test')
    for (const page of [
      { publishedPath: '//attacker.test' }, { publishedPath: '/%2E%2e/x' }, { publishedPath: '/a%2fb' },
      { slug: '401' }, { slug: '404' }, { slug: 'private', shouldPublish: false }, { isBranch: true },
      { archived: true }, { draft: true }, { collectionId: 'blog' }, { parentId: 'missing', slug: 'x' },
    ]) expect(webflowUrl(explicit, { id: 'a', ...page }, [])).toMatchObject({ url: null })
  })

  it('resumes across page sizes but refuses replay on a different project, locale or revision', () => {
    const scope = { project: 'p', site: 's', locale: 'fr', source: 'live' }
    const rows = ['a', 'b', 'c']
    const revision = webflowRevision(rows)
    const first = webflowWindow(rows, scope, revision, undefined, 1)
    expect(first).toMatchObject({ rows: ['a'], truncated: true, total: 3 })
    const next = first.nextCursor!
    expect(webflowWindow(rows, scope, revision, next, 2)).toEqual({ rows: ['b', 'c'], total: 3, nextCursor: null, truncated: false })
    for (const change of [{ project: 'other' }, { locale: 'en' }, { source: 'staged' }, { site: 'other' }]) {
      expect(() => webflowWindow(rows, { ...scope, ...change }, revision, next)).toThrow()
    }
    expect(() => webflowWindow(rows, scope, webflowRevision(['a', 'c']), next)).toThrow()
    expect(() => webflowWindow(rows, scope, revision, next + '!')).toThrow()
  })

  it('limits reference traversal to the selected site and locale and marks cycles without fetching them', async () => {
    const schema: WebflowCollection = {
      id: 'posts', displayName: 'Posts', singularName: 'Post',
      fields: [{ id: 'r', displayName: 'Related', slug: 'related', type: 'MultiReference', isRequired: false,
        validations: { collectionId: 'posts' } },
      { id: 'q', displayName: 'Other', slug: 'other', type: 'Reference', isRequired: false,
        metadata: { collectionId: 'foreign' } }],
    }
    const item: WebflowItem = { id: 'a', cmsLocaleId: 'cms-fr', createdOn: '1', lastUpdated: '1', lastPublished: '1',
      fieldData: { name: 'A', slug: 'a', related: ['b'], other: 'x' } }
    const paths: string[] = []
    const client = createWebflowClient({ siteId: 's', token: 'test-token', fetchImpl: async url => {
      paths.push(String(url))
      return Response.json({ ...item, id: 'b', fieldData: { name: 'B', slug: 'b', related: ['a'] } })
    } })
    expect(await readWebflowReferences(client, [schema], schema, item, 'live')).toMatchObject([
      { itemId: 'b', name: 'B', coverage: 'complete' }, { itemId: 'a', coverage: 'cycle' }, { itemId: 'x', coverage: 'unavailable' },
    ])
    expect(paths).toEqual(['https://api.webflow.com/v2/collections/posts/items/b/live?cmsLocaleId=cms-fr'])
  })
})
