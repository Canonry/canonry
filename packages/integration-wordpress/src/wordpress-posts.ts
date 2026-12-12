import { createHash } from 'node:crypto'
import type {
  WordpressCreatePostInput,
  WordpressEnv,
  WordpressListPostsInput,
  WordpressPostCreateDto,
  WordpressPostDetailDto,
  WordpressPostListDto,
  WordpressPostSummaryDto,
  WordpressUpdatePostInput,
} from '@canonry/canonry-contracts'
import {
  asRecord,
  isRetryableHttpError,
  retryAfterDelayMs,
  withRetry,
  WORDPRESS_POST_REFERENCE_META_KEY,
  wordpressCreatePostInputSchema,
  wordpressListPostsInputSchema,
  wordpressPostDetailDtoSchema,
  wordpressPostSummaryDtoSchema,
  wordpressUpdatePostInputSchema,
} from '@canonry/canonry-contracts'
import { fetchWordpressRest, resolveEnvironment } from './wordpress-client.js'
import type { WordpressClientConnection, WordpressSiteContext } from './types.js'
import { WordpressApiError } from './types.js'

const POSTS = '/wp-json/wp/v2/posts'
const REFERENCE = 'canonry_reference'
const SUMMARY_FIELDS = `id,slug,title.raw,status,modified_gmt,link,meta.${WORDPRESS_POST_REFERENCE_META_KEY}`
const DETAIL_FIELDS = `${SUMMARY_FIELDS},content.raw,excerpt.raw,categories,tags,author,featured_media,canonry_revision`
const PER_PAGE = 100
const REFERENCE_SETUP = 'WordPress does not expose guarded writable post references. Install or update Canonry Traffic Logger, or install the post reference snippet in docs/wordpress-setup.md. To create without a reference, pass --no-reference.'

const pendingCreates = new Map<string, Promise<WordpressPostCreateDto>>()

class PostHttpError extends WordpressApiError {
  constructor(
    code: WordpressApiError['code'],
    message: string,
    readonly status: number,
    readonly retryAfter: string | undefined = undefined,
  ) {
    super(code, message, status)
  }
}

function unknownWrite(id?: number): WordpressApiError {
  const recovery = id === undefined
    ? 'List posts by reference, or inspect the intended slug if you opted out of a reference'
    : `Read WordPress post ${id}`
  return new WordpressApiError('UNKNOWN_OUTCOME', `WordPress may have applied the write. ${recovery} before attempting another write.`, 502)
}

function invalidInput(message: string): WordpressApiError {
  return new WordpressApiError('VALIDATION_ERROR', message, 400)
}

function invalidPostResponse(): WordpressApiError {
  return new WordpressApiError('UPSTREAM_ERROR', 'WordPress returned an incomplete or invalid post response.', 502)
}

async function requestOnce(
  connection: WordpressClientConnection,
  site: WordpressSiteContext,
  path: string,
  init?: RequestInit,
  writeId?: number,
): Promise<{ body: unknown; response: Response }> {
  const writing = init?.method === 'POST'
  let response: Response
  try {
    response = await fetchWordpressRest(connection, site.siteUrl, path, init)
  } catch (error) {
    if (connection.itemErrorCode?.(error) === 'VALIDATION_ERROR') {
      throw new PostHttpError('VALIDATION_ERROR', 'WordPress site URL was refused.', 400)
    }
    if (writing) throw unknownWrite(writeId)
    throw new PostHttpError('UPSTREAM_ERROR', 'Could not reach the WordPress REST API.', 502)
  }

  if (response.status === 401 || response.status === 403) {
    throw new PostHttpError('AUTH_INVALID', 'WordPress rejected the application password or the user lacks permission for this action.', response.status)
  }
  if (response.status === 404) {
    throw new PostHttpError('NOT_FOUND', 'WordPress post or endpoint could not be found.', 404)
  }
  if (response.status === 409) {
    throw new PostHttpError('CONFLICT', 'The WordPress post changed or the slug or reference is already in use. Read the post before attempting another write.', 409)
  }
  if (response.status === 429) {
    throw new PostHttpError('UPSTREAM_ERROR', 'WordPress API rate limit exceeded.', 429, response.headers.get('retry-after') ?? undefined)
  }
  if (writing && (response.status >= 500 || response.status === 408 || response.status < 400 && !response.ok)) {
    throw unknownWrite(writeId)
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    if (writing) throw unknownWrite(writeId)
    throw new PostHttpError('UPSTREAM_ERROR', 'WordPress returned a non-JSON post response.', 502)
  }

  if (!response.ok) {
    const code = asRecord(body)?.code
    if (writing && (code === 'rest_invalid_featured_media' || code === 'rest_meta_database_error')) {
      throw unknownWrite(writeId)
    }
    const status = response.status
    const retryAfter = response.headers.get('retry-after') ?? undefined
    throw new PostHttpError(
      status >= 500 || retryAfter ? 'UPSTREAM_ERROR' : 'VALIDATION_ERROR',
      `WordPress rejected the post request (HTTP ${status}).`,
      status,
      retryAfter,
    )
  }
  return { body, response }
}

function request(
  connection: WordpressClientConnection,
  site: WordpressSiteContext,
  path: string,
  init?: RequestInit,
  writeId?: number,
) {
  if (init?.method === 'POST') return requestOnce(connection, site, path, init, writeId)
  return withRetry(() => requestOnce(connection, site, path, init), {
    isRetryable: isRetryableHttpError,
    computeDelayMs: (_attempt, error, delay) => retryAfterDelayMs(error) ?? delay,
  })
}

function summary(raw: unknown): WordpressPostSummaryDto {
  const row = asRecord(raw)
  const rawModified = row?.modified_gmt
  // WordPress omits the timezone suffix from its UTC timestamp.
  const modified = typeof rawModified === 'string'
    ? Date.parse(rawModified.endsWith('Z') ? rawModified : `${rawModified}Z`)
    : Number.NaN
  const reference = asRecord(row?.meta)?.[WORDPRESS_POST_REFERENCE_META_KEY]
  const parsed = wordpressPostSummaryDtoSchema.safeParse({
    id: row?.id,
    slug: row?.slug,
    title: asRecord(row?.title)?.raw,
    status: row?.status,
    modifiedAt: Number.isFinite(modified) ? new Date(modified).toISOString() : null,
    link: row?.link ?? null,
    reference: reference === '' || reference == null ? null : reference,
  })
  if (!parsed.success) throw invalidPostResponse()
  return parsed.data
}

function detail(raw: unknown, env: WordpressEnv): WordpressPostDetailDto {
  const row = asRecord(raw)
  const parsed = wordpressPostDetailDtoSchema.safeParse({
    ...summary(row),
    env,
    revision: row?.canonry_revision ?? null,
    content: asRecord(row?.content)?.raw,
    excerpt: asRecord(row?.excerpt)?.raw,
    categories: row?.categories,
    tags: row?.tags,
    author: row?.author,
    featuredMedia: row?.featured_media,
  })
  if (!parsed.success) throw invalidPostResponse()
  return parsed.data
}

async function readPost(
  connection: WordpressClientConnection, site: WordpressSiteContext, id: number,
): Promise<WordpressPostDetailDto> {
  if (!Number.isSafeInteger(id) || id <= 0) throw invalidInput('Post ID must be a positive integer.')
  const { body } = await request(connection, site, `${POSTS}/${id}?context=edit&_fields=${DETAIL_FIELDS}`)
  const post = detail(body, site.env)
  if (post.id !== id) throw invalidPostResponse()
  return post
}

export function getPost(
  connection: WordpressClientConnection, id: number, env?: WordpressEnv,
): Promise<WordpressPostDetailDto> {
  return readPost(connection, resolveEnvironment(connection, env), id)
}

async function requirePostReferences(connection: WordpressClientConnection, site: WordpressSiteContext): Promise<void> {
  const { body } = await request(connection, site, POSTS, { method: 'OPTIONS' })
  const endpoints = asRecord(body)?.endpoints
  const supports = (method: string, check: (args: Record<string, unknown>) => boolean) =>
    Array.isArray(endpoints) && endpoints.some(endpoint => {
      const handler = asRecord(endpoint)
      const args = asRecord(handler?.args)
      return args !== null && Array.isArray(handler?.methods) && handler.methods.includes(method) && check(args)
    })
  const writable = supports('POST', args => {
    const fields = asRecord(asRecord(args.meta)?.properties)
    const reference = asRecord(fields?.[WORDPRESS_POST_REFERENCE_META_KEY])
    return reference?.type === 'string' && reference.readonly !== true
  })
  if (!writable || !supports('GET', args => asRecord(args[REFERENCE])?.type === 'string')) {
    throw new WordpressApiError('UNSUPPORTED', REFERENCE_SETUP, 400)
  }
}

async function postsPage(
  connection: WordpressClientConnection,
  site: WordpressSiteContext,
  filters: Pick<WordpressListPostsInput, 'status' | 'reference'> & { slug?: string },
  page: number,
) {
  const query = new URLSearchParams({
    context: 'edit',
    _fields: SUMMARY_FIELDS,
    orderby: 'id',
    order: 'desc',
    per_page: String(PER_PAGE),
    page: String(page),
  })
  query.set('status[]', filters.status ?? 'any')
  if (filters.reference !== undefined) query.set(REFERENCE, filters.reference)
  if (filters.slug !== undefined) query.set('slug', filters.slug)
  const { body, response } = await request(connection, site, `${POSTS}?${query}`)
  const totalPages = Number(response.headers.get('x-wp-totalpages'))
  if (!Array.isArray(body) || response.headers.get('x-wp-totalpages') === null && body.length === PER_PAGE
    || !Number.isSafeInteger(totalPages) || totalPages < 0) {
    throw invalidPostResponse()
  }
  return { posts: body.map(summary), totalPages }
}

function cursorScope(site: WordpressSiteContext, status?: string, reference?: string): string {
  return createHash('sha256').update(JSON.stringify([site.siteUrl, site.env, status, reference])).digest('base64url')
}

export async function listPosts(
  connection: WordpressClientConnection, options: WordpressListPostsInput = {}, env?: WordpressEnv,
): Promise<WordpressPostListDto> {
  const parsed = wordpressListPostsInputSchema.safeParse(options)
  if (!parsed.success) throw invalidInput('Invalid WordPress post status, reference, or cursor.')
  const { status, reference, cursor } = parsed.data
  const site = resolveEnvironment(connection, env)
  const scope = cursorScope(site, status, reference)
  const parts = cursor?.split('.') ?? ['1', scope]
  const [value, cursorHash] = parts
  const page = Number(value)
  if (!Number.isSafeInteger(page) || page <= 0 || String(page) !== value || cursorHash !== scope || parts.length !== 2) {
    throw invalidInput('Invalid WordPress post cursor for this site or filter.')
  }
  if (reference !== undefined) await requirePostReferences(connection, site)
  const { posts, totalPages } = await postsPage(connection, site, { status, reference }, page)
  return {
    env: site.env,
    posts: reference === undefined ? posts : posts.filter(post => post.reference === reference),
    nextCursor: page < totalPages ? `${page + 1}.${scope}` : null,
  }
}

async function findPostByReference(
  connection: WordpressClientConnection, site: WordpressSiteContext, reference: string,
): Promise<WordpressPostDetailDto | null> {
  let match: WordpressPostSummaryDto | undefined
  for (let page = 1; ; page++) {
    const found = await postsPage(connection, site, { reference }, page)
    for (const post of found.posts) {
      if (post.reference !== reference) continue
      if (match) throw new WordpressApiError('CONFLICT', 'Multiple WordPress posts have this reference.', 409)
      match = post
    }
    if (page >= found.totalPages) break
  }
  if (!match) return null
  const existing = await readPost(connection, site, match.id)
  if (existing.reference !== reference) {
    throw new WordpressApiError('CONFLICT', 'The WordPress post reference changed during lookup.', 409)
  }
  return existing
}

type PostFields = Pick<WordpressPostDetailDto, 'title' | 'slug' | 'status' | 'content' | 'excerpt' | 'categories' | 'tags' | 'author' | 'featuredMedia' | 'reference'>

function restFields({ title, slug, content, excerpt, categories, tags, author, featuredMedia }: Partial<PostFields>) {
  return { title, slug, content, excerpt, categories, tags, author, featured_media: featuredMedia }
}

function sameTerms(actual: number[], expected: number[]): boolean {
  const uniqueActual = new Set(actual)
  const uniqueExpected = new Set(expected)
  return uniqueActual.size === uniqueExpected.size && expected.every(id => uniqueActual.has(id))
}

async function verifyWrite(
  connection: WordpressClientConnection, site: WordpressSiteContext, id: number, expected: PostFields,
): Promise<WordpressPostDetailDto> {
  let saved: WordpressPostDetailDto
  try {
    saved = await readPost(connection, site, id)
  } catch {
    throw unknownWrite(id)
  }
  const { categories, tags, ...textAndIds } = expected
  const mismatches = (Object.keys(textAndIds) as Array<keyof typeof textAndIds>)
    .filter(key => textAndIds[key] !== saved[key])
  const problems: string[] = [...mismatches]
  if (!sameTerms(saved.categories, categories)) problems.push('categories')
  if (!sameTerms(saved.tags, tags)) problems.push('tags')
  if (problems.length) {
    throw new WordpressApiError('UPSTREAM_ERROR', `WordPress post ${id} read-back differed on: ${problems.join(', ')}.`, 502)
  }
  return saved
}

async function createAndReadPost(
  connection: WordpressClientConnection, site: WordpressSiteContext, input: WordpressCreatePostInput,
): Promise<WordpressPostCreateDto> {
  const reference = input.reference ?? null
  if (reference !== null) {
    await requirePostReferences(connection, site)
    const existing = await findPostByReference(connection, site, reference)
    if (existing) return { ...existing, adopted: true }
  }
  const { posts } = await postsPage(connection, site, { slug: input.slug }, 1)
  if (posts.some(post => post.slug === input.slug)) {
    throw new WordpressApiError('CONFLICT', 'A WordPress post already uses this slug.', 409)
  }
  const endpoint = reference === null ? POSTS : '/wp-json/canonry/v1/drafts'
  const { body, response } = await request(connection, site, `${endpoint}?context=edit&_fields=${DETAIL_FIELDS}`, {
    method: 'POST',
    headers: reference === null ? { 'X-Canonry-Unreferenced': '1' } : undefined,
    body: JSON.stringify({
      ...restFields(input),
      status: 'draft',
      ...(reference === null ? {} : { meta: { [WORDPRESS_POST_REFERENCE_META_KEY]: reference } }),
    }),
  })
  const id = asRecord(body)?.id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw unknownWrite()
  if (response.headers.get('x-canonry-adopted') === '1') {
    const adopted = await readPost(connection, site, id)
    if (reference === null || adopted.reference !== reference) throw unknownWrite(id)
    return { ...adopted, adopted: true }
  }
  let receipt: WordpressPostDetailDto
  try {
    receipt = detail(body, site.env)
  } catch {
    throw unknownWrite(id)
  }
  const expected = {
    title: input.title,
    slug: input.slug,
    status: 'draft',
    content: input.content ?? '',
    excerpt: input.excerpt ?? '',
    categories: input.categories ?? receipt.categories,
    tags: input.tags ?? [],
    author: input.author ?? receipt.author,
    featuredMedia: input.featuredMedia ?? 0,
    reference,
  }
  return { ...await verifyWrite(connection, site, id, expected), adopted: false }
}

export async function createPost(
  connection: WordpressClientConnection, input: WordpressCreatePostInput, env?: WordpressEnv,
): Promise<WordpressPostCreateDto> {
  const parsed = wordpressCreatePostInputSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid WordPress create input.')
  const site = resolveEnvironment(connection, env)
  const key = JSON.stringify([site.siteUrl, parsed.data.reference ?? null, parsed.data.reference ? null : parsed.data.slug])
  // Queue callers sharing a reference, but perform the follow-up lookup using
  // each caller's credentials. WordPress guards writes from other processes.
  const previous = pendingCreates.get(key)
  const create = async () => createAndReadPost(connection, site, parsed.data)
  const pending = previous ? previous.then(create, create) : create()
  pendingCreates.set(key, pending)
  try {
    return await pending
  } finally {
    if (pendingCreates.get(key) === pending) pendingCreates.delete(key)
  }
}

export async function updatePost(
  connection: WordpressClientConnection, id: number, input: WordpressUpdatePostInput, env?: WordpressEnv,
): Promise<WordpressPostDetailDto> {
  const parsed = wordpressUpdatePostInputSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid WordPress update input.')
  const site = resolveEnvironment(connection, env)
  const current = await readPost(connection, site, id)
  if (current.status !== 'draft') {
    throw new WordpressApiError('CONFLICT', 'WordPress post must be a draft before it can be updated.', 409)
  }
  const { expectedRevision, ...patch } = parsed.data
  if (!current.revision) {
    throw invalidInput('Guarded draft updates require the current Canonry Post References module on the WordPress site.')
  }
  if (current.revision !== expectedRevision) {
    throw new WordpressApiError('CONFLICT', 'The WordPress post changed. Read it again before updating it.', 409)
  }
  // Core silently ignores custom preconditions. Only the module registers this route.
  await request(connection, site, `/wp-json/canonry/v1/drafts/${id}`, {
    method: 'POST',
    headers: { 'X-Canonry-Revision': expectedRevision },
    body: JSON.stringify(restFields(patch)),
  }, id)
  return verifyWrite(connection, site, id, {
    title: patch.title ?? current.title,
    slug: patch.slug ?? current.slug,
    status: current.status,
    content: patch.content ?? current.content,
    excerpt: patch.excerpt ?? current.excerpt,
    categories: patch.categories ?? current.categories,
    tags: patch.tags ?? current.tags,
    author: patch.author ?? current.author,
    featuredMedia: patch.featuredMedia ?? current.featuredMedia,
    reference: current.reference,
  })
}
