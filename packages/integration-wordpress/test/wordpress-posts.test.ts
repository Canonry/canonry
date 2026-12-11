import { describe, expect, it } from 'vitest'
import { createPost, getPost, listPosts, updatePost } from '../src/index.js'
import type { WordpressClientConnection, WordpressFetch } from '../src/index.js'
import recording from './fixtures/wordpress-posts.json' with { type: 'json' }

const fixture = { ...recording.post, canonry_revision: '1'.repeat(64) }
const input = {
  title: 'Canonry fixture & draft',
  slug: 'canonry-post-fixture',
  content: '<p>A deliberate draft.</p>',
  excerpt: 'A deliberate excerpt.',
  categories: [1],
  tags: [],
  reference: 'fixtures/wp-post-01',
}
const detail = {
  env: 'live',
  id: fixture.id,
  slug: input.slug,
  title: input.title,
  status: 'draft',
  modifiedAt: `${fixture.modified_gmt}.000Z`,
  revision: fixture.canonry_revision,
  link: fixture.link,
  reference: input.reference,
  content: input.content,
  excerpt: input.excerpt,
  categories: [1],
  tags: [],
  author: fixture.author,
  featuredMedia: 0,
}

function connection(fetchImpl: WordpressFetch): WordpressClientConnection {
  return {
    projectName: 'sample',
    url: 'https://wordpress.example',
    username: 'wordpress-operator',
    appPassword: 'secret application password',
    defaultEnv: 'live',
    createdAt: '',
    updatedAt: '',
    fetchImpl,
  }
}

function collection(rows: unknown[], pages: number): Response {
  return Response.json(rows, { headers: { 'X-WP-TotalPages': String(pages) } })
}

describe('WordPress posts', () => {
  it('retries a throttled read, returns raw editable fields, and stops on denied credentials', async () => {
    let requests = 0
    const site = connection(async (url) => {
      expect(new URL(url).pathname).toBe(`/wp-json/wp/v2/posts/${fixture.id}`)
      expect(new URL(url).searchParams.get('context')).toBe('edit')
      requests++
      if (requests === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '0' } })
      if (requests === 2) return Response.json(fixture)
      return Response.json({ message: 'secret application password' }, { status: 403 })
    })
    await expect(getPost(site, fixture.id)).resolves.toEqual(detail)
    await expect(getPost(site, fixture.id)).rejects.toMatchObject({
      code: 'AUTH_INVALID', statusCode: 403, message: expect.not.stringContaining('secret application password'),
    })
    expect(requests).toBe(3)
  })

  it('creates a draft once, verifies a separate read, and adopts the existing reference', async () => {
    let saved = false
    let writes = 0
    let readbacks = 0
    const site = connection(async (url, request) => {
      const target = new URL(url)
      if (request.method === 'OPTIONS') return Response.json(recording.options)
      if (target.pathname.endsWith(`/${fixture.id}`)) {
        readbacks++
        return Response.json(fixture)
      }
      if (request.method === 'POST') {
        writes++
        expect(target.pathname).toBe('/wp-json/canonry/v1/drafts')
        expect(JSON.parse(String(request.body))).toEqual({
          title: input.title, slug: input.slug, content: input.content, excerpt: input.excerpt,
          categories: [1], tags: [], status: 'draft', meta: { _canonry_reference: input.reference },
        })
        saved = true
        return Response.json(fixture, { status: 201 })
      }
      expect(target.pathname).toBe('/wp-json/wp/v2/posts')
      if (target.searchParams.get('canonry_reference') === input.reference) {
        return collection(saved ? [fixture] : [], saved ? 1 : 0)
      }
      expect(target.searchParams.get('slug')).toBe(input.slug)
      return collection([], 0)
    })
    const [created, adopted] = await Promise.all([
      createPost(site, input),
      createPost(site, { ...input, slug: 'different-when-adopted' }),
    ])
    expect(created).toEqual({ ...detail, adopted: false })
    expect(adopted).toEqual({ ...detail, adopted: true })
    expect(writes).toBe(1)
    expect(readbacks).toBe(2)
  })

  it('refuses an unregistered reference before issuing a POST, and gives setup steps', async () => {
    const methods: string[] = []
    const site = connection(async (_url, request) => {
      methods.push(request.method ?? 'GET')
      return Response.json(recording.optionsWithoutReference)
    })
    await expect(createPost(site, input)).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      message: expect.stringMatching(/Canonry Traffic Logger.*snippet.*--no-reference/),
    })
    expect(methods).toEqual(['OPTIONS'])
  })

  it('does not adopt a post with a different reference even if the slug matches', async () => {
    const site = connection(async (url, request) => {
      if (request.method === 'OPTIONS') return Response.json(recording.options)
      expect(request.method ?? 'GET').toBe('GET')
      const params = new URL(url).searchParams
      return params.has('canonry_reference') ? collection([], 0) : collection([fixture], 1)
    })
    await expect(createPost(site, { ...input, reference: 'another-operation' })).rejects.toMatchObject({
      code: 'CONFLICT',
    })
  })

  it('rejects a stale revision even within the same second without submitting a write', async () => {
    const site = connection(async (_url, request) => {
      expect(request.method ?? 'GET').toBe('GET')
      return Response.json(fixture)
    })
    await expect(updatePost(site, fixture.id, {
      expectedRevision: '2'.repeat(64), title: 'A stale edit',
    })).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('refuses to edit a published post even with its current modification timestamp', async () => {
    const site = connection(async (_url, request) => {
      expect(request.method ?? 'GET').toBe('GET')
      return Response.json({ ...fixture, status: 'publish' })
    })
    await expect(updatePost(site, fixture.id, {
      expectedRevision: detail.revision, title: 'An edit that would go live',
    })).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('draft') })
  })

  it('only edits through the guarded route, including when another editor publishes during the read', async () => {
    let current = { ...fixture, status: 'draft' }
    let posts = 0
    const site = connection(async (url, request) => {
      if (request.method !== 'POST') return Response.json(current)
      posts++
      const guarded = new URL(url).pathname === `/wp-json/canonry/v1/drafts/${fixture.id}`
      const revision = new Headers(request.headers).get('X-Canonry-Revision')
      if (posts === 1) current.status = 'publish'
      if (guarded && (current.status !== 'draft' || revision !== current.canonry_revision)) {
        return Response.json({ code: 'canonry_conflict' }, { status: 409 })
      }
      current = { ...current, title: { ...fixture.title, raw: 'Edited' } }
      return Response.json({ id: fixture.id })
    })
    const edit = { expectedRevision: detail.revision, title: 'Edited' }
    await expect(updatePost(site, fixture.id, edit)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(current.title.raw).toBe(input.title)
    current = { ...fixture, status: 'draft' }
    await expect(updatePost(site, fixture.id, edit)).resolves.toMatchObject({ title: 'Edited' })
    expect(posts).toBe(2)
  })

  it('does not trust a successful write response when the persisted excerpt differs', async () => {
    const site = connection(async (_url, request) => {
      if (request.method === 'POST') {
        expect(JSON.parse(String(request.body))).toEqual({ excerpt: 'Requested excerpt' })
        return Response.json({ ...fixture, excerpt: { raw: 'Requested excerpt' } })
      }
      return Response.json(fixture)
    })
    await expect(updatePost(site, fixture.id, {
      expectedRevision: detail.revision, excerpt: 'Requested excerpt',
    })).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', message: expect.stringContaining('excerpt') })
  })

  it('reports an unknown write once without returning any credential or retrying', async () => {
    let attempts = 0
    const site = connection(async (url, request) => {
      if (request.method === 'OPTIONS') return Response.json(recording.options)
      if (request.method === 'POST') {
        attempts++
        throw new DOMException(`echo ${JSON.stringify(request.headers)}`, 'TimeoutError')
      }
      const target = new URL(url)
      expect(target.pathname).toBe('/wp-json/wp/v2/posts')
      return collection([], 0)
    })
    await expect(createPost(site, input)).rejects.toMatchObject({
      code: 'UNKNOWN_OUTCOME',
      message: expect.not.stringMatching(/Basic|password|Authorization|wordpress-operator/),
    })
    expect(attempts).toBe(1)
  })

  it('pages over 230 posts once and keeps the cursor tied to its filter', async () => {
    const ids = Array.from({ length: 230 }, (_, index) => 250 - index)
    const site = connection(async (url) => {
      const params = new URL(url).searchParams
      expect(params.get('orderby')).toBe('id')
      expect(params.get('order')).toBe('desc')
      expect(params.get('status[]')).toBe('draft')
      const page = Number(params.get('page'))
      expect(Number(params.get('per_page'))).toBe(100)
      const items = ids.slice((page - 1) * 100, page * 100)
      return collection(items.map(id => ({ ...fixture, id })), 3)
    })
    const first = await listPosts(site, { status: 'draft' })
    const second = await listPosts(site, { status: 'draft', cursor: first.nextCursor! })
    const third = await listPosts(site, { status: 'draft', cursor: second.nextCursor! })
    expect([...first.posts, ...second.posts, ...third.posts].map(post => post.id)).toEqual(ids)
    expect(third.nextCursor).toBeNull()
    await expect(listPosts(site, { status: 'publish', cursor: first.nextCursor! }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })
})
