import crypto from 'node:crypto'
import type {
  WordpressAuditDto,
  WordpressAuditIssueDto,
  WordpressAuditPageDto,
  WordpressBulkMetaEntryResultDto,
  WordpressBulkMetaResultDto,
  WordpressDiffDto,
  WordpressDiffPageDto,
  WordpressEnv,
  WordpressLlmsTxtDto,
  WordpressManualAssistDto,
  WordpressMediaDto,
  WordpressMediaMimeType,
  WordpressPageDetailDto,
  WordpressPageSchemaDto,
  WordpressPageSummaryDto,
  WordpressSchemaBlockDto,
  WordpressSchemaDeployEntryResultDto,
  WordpressSchemaDeployResultDto,
  WordpressSchemaStatusPageDto,
  WordpressSchemaStatusResultDto,
  WordpressSeoStateDto,
  WordpressSiteStatusDto,
} from '@canonry/canonry-contracts'
import { asRecord, wordpressEnvSchema, describeError, escapeRegExp, batchItemErrorCode, BatchItemErrorCodes, validateWordpressMediaBytes } from '@canonry/canonry-contracts'
import type { WordpressClientConnection, WordpressConnectionRecord, WordpressRestMedia, WordpressRestPage, WordpressSiteContext, WordpressUploadMediaInput } from './types.js'
import { WordpressApiError } from './types.js'
import type { SchemaPageEntry, SchemaProfileFile } from './schema-templates.js'
import { generateSchema, isSupportedSchemaType, parseSchemaPageEntry } from './schema-templates.js'

function validateUsername(username: string): void {
  if (!username || typeof username !== 'string' || username.trim().length === 0) {
    throw new WordpressApiError('AUTH_INVALID', 'Username is required and must be a non-empty string', 400)
  }
}

function validateAppPassword(appPassword: string): void {
  if (!appPassword || typeof appPassword !== 'string' || appPassword.trim().length === 0) {
    throw new WordpressApiError('AUTH_INVALID', 'Application password is required and must be a non-empty string', 400)
  }
}

function validateSiteUrl(siteUrl: string): void {
  if (!siteUrl || typeof siteUrl !== 'string' || siteUrl.trim().length === 0) {
    throw new WordpressApiError('AUTH_INVALID', 'Site URL is required and must be a non-empty string', 400)
  }
  try {
    const url = new URL(siteUrl)
    if (!url.protocol.startsWith('http')) {
      throw new WordpressApiError('AUTH_INVALID', 'Site URL must be an HTTP or HTTPS URL', 400)
    }
    // Recommend HTTPS for security
    if (url.protocol !== 'https:') {
      // Log warning? Not throwing, just note.
    }
  } catch {
    throw new WordpressApiError('AUTH_INVALID', 'Site URL must be a valid URL', 400)
  }
}

function validateConnection(connection: WordpressConnectionRecord, siteUrl: string): void {
  validateUsername(connection.username)
  validateAppPassword(connection.appPassword)
  validateSiteUrl(siteUrl)
}

// HTTP request timeout (30 s for authenticated REST calls, 60 s for media uploads, 15 s for public HTML fetches).
// Prevents the process from hanging indefinitely on a slow or unresponsive WordPress site.
const WP_REQUEST_TIMEOUT_MS = 30_000
const WP_MEDIA_UPLOAD_TIMEOUT_MS = 60_000
const WP_FETCH_TEXT_TIMEOUT_MS = 15_000
const WP_MAX_TEXT_BYTES = 5 * 1024 * 1024
const WP_MAX_ERROR_BODY_CHARS = 500

const PAGE_FIELDS = 'id,slug,status,link,modified,modified_gmt,title,content,meta,featured_media'
const PAGE_LIST_FIELDS = 'id,slug,status,link,modified,modified_gmt,title'
const VERIFY_PAGE_FIELDS = 'id,status'
const VERIFY_USER_FIELDS = 'id,slug'
const SEO_TARGETS = [
  {
    pluginHints: ['wordpress-seo', 'yoast'],
    titleKey: '_yoast_wpseo_title',
    descriptionKey: '_yoast_wpseo_metadesc',
    noindexKey: '_yoast_wpseo_meta-robots-noindex',
  },
  {
    pluginHints: ['all-in-one-seo-pack', 'aioseo'],
    titleKey: '_aioseo_title',
    descriptionKey: '_aioseo_description',
    noindexKey: '_aioseo_noindex',
  },
  {
    pluginHints: ['seo-by-rank-math', 'rank-math'],
    titleKey: 'rank_math_title',
    descriptionKey: 'rank_math_description',
    noindexKey: 'rank_math_robots',
  },
] as const
const THIN_CONTENT_WORD_COUNT = 250

function normalizeSiteUrl(url: string): string {
  return url.replace(/\/$/, '')
}

function encodeBasicAuth(username: string, appPassword: string): string {
  return Buffer.from(`${username}:${appPassword}`).toString('base64')
}

function buildAuthErrorMessage(res: Response, responseText: string): string {
  let wordpressCode: string | null = null
  try {
    const parsed = JSON.parse(responseText) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const payload = parsed as Record<string, unknown>
      if (typeof payload.code === 'string') wordpressCode = payload.code
    }
  } catch {
    // ignore parse errors
  }

  if (res.status === 401 && wordpressCode === 'rest_not_logged_in') {
    return 'Authentication failed — the username or application password is incorrect. Verify the app password belongs to the user specified with --user.'
  }

  if ((res.status === 401 || res.status === 403) && wordpressCode) {
    return 'Authenticated but lacking permission — check that the user has Administrator or Editor role.'
  }

  return 'WordPress credentials are invalid or lack permission for this action'
}

export function fetchWordpressRest(
  connection: WordpressClientConnection,
  siteUrl: string,
  path: string,
  init?: RequestInit,
  timeoutMs = WP_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const isFormDataBody = typeof FormData !== 'undefined' && init?.body instanceof FormData
  return (connection.fetchImpl ?? fetch)(`${normalizeSiteUrl(siteUrl)}${path}`, {
    ...init,
    // Do not let global fetch follow redirects with Basic Auth credentials.
    redirect: 'error',
    headers: {
      'Authorization': `Basic ${encodeBasicAuth(connection.username, connection.appPassword)}`,
      ...(init?.body != null && !isFormDataBody ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  })
}

async function fetchJson<T>(
  connection: WordpressClientConnection,
  siteUrl: string,
  path: string,
  init?: RequestInit,
  timeoutMs = WP_REQUEST_TIMEOUT_MS,
): Promise<{ body: T; response: Response }> {
  const res = await fetchWordpressRest(connection, siteUrl, path, init, timeoutMs)

  if (res.status === 401 || res.status === 403) {
    const text = await readBoundedText(res, 64 * 1024).catch(() => '')
    const errorMessage = buildAuthErrorMessage(res, text)
    throw new WordpressApiError('AUTH_INVALID', errorMessage, res.status)
  }

  if (res.status === 429) {
    throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress API rate limit exceeded', 429)
  }

  if (res.status === 404) {
    throw new WordpressApiError('NOT_FOUND', 'WordPress endpoint not found', 404)
  }

  if (!res.ok) {
    const text = await readBoundedText(res, 64 * 1024).catch(() => '')
    // A proxy may echo the request header or its value. Remove both before
    // shortening the diagnostic, so a partial credential cannot survive.
    const encoded = encodeBasicAuth(connection.username, connection.appPassword)
    let detail = (text || res.statusText).replaceAll(`Basic ${encoded}`, '***').replaceAll(encoded, '***')
    if (connection.appPassword) detail = detail.replaceAll(connection.appPassword, '***')
    if (connection.username) detail = detail.replaceAll(connection.username, '***')
    if (detail.length > WP_MAX_ERROR_BODY_CHARS) {
      detail = `${detail.slice(0, WP_MAX_ERROR_BODY_CHARS)}...`
    }
    throw new WordpressApiError('UPSTREAM_ERROR', `WordPress API error (${res.status}): ${detail}`, res.status)
  }

  let body: T
  try {
    body = (await res.json()) as T
  } catch {
    throw new WordpressApiError('UPSTREAM_ERROR', `WordPress API returned a non-JSON response (${res.status})`, 502)
  }

  return {
    body,
    response: res,
  }
}

async function verifyAuthenticatedRestAccess(
  connection: WordpressClientConnection,
  siteUrl: string,
): Promise<{ id: number; slug: string }> {
  const { body } = await fetchJson<{ id: number; slug: string }>(
    connection,
    siteUrl,
    `/wp-json/wp/v2/users/me?_fields=${VERIFY_USER_FIELDS}`,
  )
  return { id: body.id, slug: body.slug }
}

async function fetchPageCollectionSummary(
  connection: WordpressClientConnection,
  siteUrl: string,
  options?: { context?: 'view' | 'edit' },
): Promise<Response> {
  const params = new URLSearchParams({
    per_page: '1',
    _fields: VERIFY_PAGE_FIELDS,
  })
  if (options?.context) {
    params.set('context', options.context)
  }

  const { response } = await fetchJson<WordpressRestPage[]>(
    connection,
    siteUrl,
    `/wp-json/wp/v2/pages?${params.toString()}`,
  )
  return response
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    const text = await res.text()
    return Buffer.byteLength(text, 'utf8') > maxBytes ? text.slice(0, maxBytes) : text
  }
  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      const remaining = maxBytes - total
      if (remaining <= 0) {
        await reader.cancel()
        break
      }
      if (value.byteLength > remaining) {
        chunks.push(Buffer.from(value.buffer, value.byteOffset, remaining))
        total += remaining
        await reader.cancel()
        break
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
      total += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

async function fetchText(connection: WordpressClientConnection, url: string): Promise<string | null> {
  try {
    const res = await (connection.fetchImpl ?? fetch)(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(WP_FETCH_TEXT_TIMEOUT_MS),
    })
    if (!res.ok) return null
    return await readBoundedText(res, WP_MAX_TEXT_BYTES)
  } catch {
    return null
  }
}

function stripHtml(input: string): string {
  return input
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractMetaContent(html: string, name: string): string | null {
  const patterns = [
    new RegExp(`<meta[^>]+name=["']${name}["'][^>]+content=["']([^"']*)["'][^>]*>`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+name=["']${name}["'][^>]*>`, 'i'),
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(html)
    if (match?.[1] != null) return match[1].trim() || null
  }
  return null
}

function extractTitle(html: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  return match?.[1] ? stripHtml(match[1]) || null : null
}

function extractGeneratorVersion(html: string): string | null {
  const generator = extractMetaContent(html, 'generator')
  if (!generator) return null
  const match = /WordPress\s+(\d[^ ]*)/i.exec(generator)
  return match?.[1] ?? generator
}

function extractSchemaBlocks(html: string): WordpressSchemaBlockDto[] {
  const blocks: WordpressSchemaBlockDto[] = []
  const regex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  let match: RegExpExecArray | null
  while ((match = regex.exec(html)) !== null) {
    const raw = match[1]?.trim()
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown> | Record<string, unknown>[]
      const items = Array.isArray(parsed) ? parsed : [parsed]
      for (const item of items) {
        const type = typeof item['@type'] === 'string'
          ? String(item['@type'])
          : Array.isArray(item['@type'])
            ? String(item['@type'][0] ?? 'Unknown')
            : 'Unknown'
        blocks.push({
          type,
          json: item,
        })
      }
    } catch {
      continue
    }
  }
  return blocks
}

function summarizeSeoFromHtml(html: string): Pick<WordpressSeoStateDto, 'title' | 'description' | 'noindex'> {
  const description = extractMetaContent(html, 'description')
  const robots = extractMetaContent(html, 'robots')
  return {
    title: extractTitle(html),
    description,
    noindex: robots == null ? null : /\bnoindex\b/i.test(robots),
  }
}

function computeWordCount(content: string): number {
  const clean = stripHtml(content)
  if (!clean) return 0
  return clean.split(/\s+/).filter(Boolean).length
}

function buildSnippet(content: string): string {
  const text = stripHtml(content)
  if (text.length <= 160) return text
  return `${text.slice(0, 157)}...`
}

function contentHash(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex')
}

function buildAmbiguousSlugMessage(slug: string, pages: WordpressRestPage[]): string {
  const candidates = pages
    .map((page) => {
      const title = stripHtml(page.title?.rendered ?? '') || '(untitled)'
      return `#${page.id} "${title}"`
    })
    .join(', ')
  return `Multiple pages matched slug "${slug}". Candidates: ${candidates}.`
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  iteratee: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length)
  let nextIndex = 0

  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex
      nextIndex += 1
      results[index] = await iteratee(items[index]!, index)
    }
  }

  const workerCount = Math.max(1, Math.min(limit, items.length))
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return results
}

function resolveSeoWriteTargets(
  meta: Record<string, unknown> | undefined,
  plugins: string[] | null,
): WordpressSeoStateDto['writeTargets'] {
  if (!meta) return []
  const keys = new Set(Object.keys(meta))
  const pluginList = plugins ?? []
  const targets: string[] = []

  for (const target of SEO_TARGETS) {
    const hinted = target.pluginHints.some((hint) => pluginList.some((plugin) => plugin.includes(hint)))
    if (!hinted && !keys.has(target.titleKey) && !keys.has(target.descriptionKey) && !keys.has(target.noindexKey)) {
      continue
    }
    if (keys.has(target.titleKey)) targets.push(target.titleKey)
    if (keys.has(target.descriptionKey)) targets.push(target.descriptionKey)
    if (keys.has(target.noindexKey)) targets.push(target.noindexKey)
  }

  return [...new Set(targets)]
}

function buildSeoState(
  page: WordpressRestPage,
  html: string | null,
  plugins: string[] | null,
): WordpressSeoStateDto {
  const renderedSeo = html ? summarizeSeoFromHtml(html) : { title: null, description: null, noindex: null }
  const writeTargets = resolveSeoWriteTargets(page.meta, plugins)
  return {
    title: renderedSeo.title,
    description: renderedSeo.description,
    noindex: renderedSeo.noindex,
    writable: writeTargets.length > 0,
    writeTargets,
  }
}

export function resolveEnvironment(
  connection: WordpressConnectionRecord,
  requestedEnv?: WordpressEnv,
): WordpressSiteContext {
  const env = requestedEnv ?? connection.defaultEnv
  if (env === 'staging') {
    if (!connection.stagingUrl) {
      throw new WordpressApiError('VALIDATION_ERROR', 'No staging URL configured for this project. Reconnect with --staging-url or use --live.', 400)
    }
    return { env, siteUrl: normalizeSiteUrl(connection.stagingUrl) }
  }

  return { env: 'live', siteUrl: normalizeSiteUrl(connection.url) }
}

export function getWpStagingAdminUrl(url: string): string {
  return `${normalizeSiteUrl(url)}/wp-admin/admin.php?page=wpstg_clone`
}

export async function verifyWordpressConnection(
  connection: WordpressClientConnection,
): Promise<WordpressSiteStatusDto> {
  const site = resolveEnvironment({ ...connection, defaultEnv: 'live' }, 'live')
  validateConnection(connection, site.siteUrl)
  const userInfo = await verifyAuthenticatedRestAccess(connection, site.siteUrl)
  const response = await fetchPageCollectionSummary(connection, site.siteUrl, { context: 'view' })
  const homeHtml = await fetchText(connection, site.siteUrl)
  return {
    url: site.siteUrl,
    reachable: true,
    pageCount: Number.parseInt(response.headers.get('x-wp-total') ?? '0', 10) || 0,
    version: homeHtml ? extractGeneratorVersion(homeHtml) : null,
    plugins: [],
    authenticatedUser: userInfo,
  }
}

export async function getSiteStatus(
  connection: WordpressClientConnection,
  env: WordpressEnv,
): Promise<WordpressSiteStatusDto> {
  const site = resolveEnvironment(connection, env)
  validateConnection(connection, site.siteUrl)
  try {
    const userInfo = await verifyAuthenticatedRestAccess(connection, site.siteUrl)
    const [response, homeHtml, plugins] = await Promise.all([
      fetchPageCollectionSummary(connection, site.siteUrl, { context: 'view' }),
      fetchText(connection, site.siteUrl),
      listActivePlugins(connection, env),
    ])
    return {
      url: site.siteUrl,
      reachable: true,
      pageCount: Number.parseInt(response.headers.get('x-wp-total') ?? '0', 10) || 0,
      version: homeHtml ? extractGeneratorVersion(homeHtml) : null,
      plugins: plugins ?? [],
      authenticatedUser: userInfo,
    }
  } catch (error) {
    const message = describeError(error)
    return {
      url: site.siteUrl,
      reachable: false,
      pageCount: null,
      version: null,
      error: message,
      plugins: [],
    }
  }
}

export async function listActivePlugins(
  connection: WordpressClientConnection,
  env: WordpressEnv,
): Promise<string[] | null> {
  const site = resolveEnvironment(connection, env)
  try {
    const allPlugins: Array<{ plugin: string; status: string }> = []
    let page = 1
    let totalPages = 1

    while (page <= totalPages) {
      const { body, response } = await fetchJson<Array<{ plugin: string; status: string }>>(
        connection,
        site.siteUrl,
        `/wp-json/wp/v2/plugins?per_page=100&page=${page}&_fields=plugin,status`,
      )
      totalPages = Number.parseInt(response.headers.get('x-wp-totalpages') ?? '1', 10) || 1
      allPlugins.push(...body)
      page += 1
    }

    return allPlugins
      .filter((plugin) => plugin.status === 'active')
      .map((plugin) => plugin.plugin)
      .sort()
  } catch (error) {
    if (error instanceof WordpressApiError && (error.statusCode === 403 || error.statusCode === 404)) {
      return null
    }
    return null
  }
}

async function* pageBatches(
  connection: WordpressClientConnection,
  site: WordpressSiteContext,
  fields: string,
): AsyncGenerator<WordpressRestPage[]> {
  let totalPages = 1
  for (let page = 1; page <= totalPages; page++) {
    const { body, response } = await fetchJson<WordpressRestPage[]>(
      connection,
      site.siteUrl,
      `/wp-json/wp/v2/pages?per_page=100&page=${page}&context=edit&_fields=${fields}`,
    )
    totalPages = Number.parseInt(response.headers.get('x-wp-totalpages') ?? '1', 10) || 1
    yield body
  }
}

export async function listPages(
  connection: WordpressClientConnection,
  env?: WordpressEnv,
): Promise<WordpressPageSummaryDto[]> {
  const pages: WordpressPageSummaryDto[] = []
  for await (const body of pageBatches(connection, resolveEnvironment(connection, env), PAGE_LIST_FIELDS)) {
    pages.push(...body.map((entry) => ({
      id: entry.id,
      slug: entry.slug,
      title: stripHtml(entry.title?.rendered ?? ''),
      status: entry.status,
      modifiedAt: entry.modified ?? entry.modified_gmt ?? null,
      link: entry.link ?? null,
    })))
  }

  return pages
}

export async function getPageBySlug(
  connection: WordpressClientConnection,
  slug: string,
  env?: WordpressEnv,
): Promise<WordpressRestPage> {
  const site = resolveEnvironment(connection, env)
  const { body } = await fetchJson<WordpressRestPage[]>(
    connection,
    site.siteUrl,
    `/wp-json/wp/v2/pages?slug=${encodeURIComponent(slug)}&per_page=100&context=edit&status=any&_fields=${PAGE_FIELDS}`,
  )

  if (body.length === 0) {
    throw new WordpressApiError('NOT_FOUND', `No WordPress page found for slug "${slug}"`, 404)
  }

  const exact = body.filter((page) => page.slug === slug)
  if (exact.length === 1) return exact[0]!
  if (exact.length > 1) {
    throw new WordpressApiError('VALIDATION_ERROR', buildAmbiguousSlugMessage(slug, exact), 400)
  }

  if (body.length > 1) {
    throw new WordpressApiError('VALIDATION_ERROR', buildAmbiguousSlugMessage(slug, body), 400)
  }

  return body[0]!
}

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase()
  return (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host === '::1'
    || host === '0.0.0.0'
    || host === '::'
    || /^127\./.test(host)
    || /^::ffff:(?:127\.|7f[0-9a-f]{2}:|0\.0\.0\.0$|0:0$)/i.test(host)
  )
}

async function fetchRenderedPage(
  connection: WordpressClientConnection,
  siteUrl: string,
  link: string | undefined | null,
): Promise<string | null> {
  if (!link) return null
  let parsedSite: URL
  let parsedLink: URL
  try {
    parsedSite = new URL(siteUrl)
    parsedLink = new URL(link)
  } catch {
    return null
  }
  if (parsedLink.protocol !== 'http:' && parsedLink.protocol !== 'https:') {
    return null
  }
  // A remote WordPress site must never steer a local allowLoopback install into
  // fetching a loopback address via a crafted `page.link`, while legitimate
  // headless/CDN frontends remain supported through `connection.fetchImpl`.
  if (isLoopbackHostname(parsedLink.hostname) && !isLoopbackHostname(parsedSite.hostname)) {
    return null
  }
  return fetchText(connection, parsedLink.toString())
}

export async function getPageDetail(
  connection: WordpressClientConnection,
  slug: string,
  env?: WordpressEnv,
  plugins?: string[] | null,
): Promise<WordpressPageDetailDto> {
  const site = resolveEnvironment(connection, env)
  const [page, resolvedPlugins] = await Promise.all([
    getPageBySlug(connection, slug, site.env),
    plugins === undefined ? listActivePlugins(connection, site.env) : plugins,
  ])
  return renderPageDetail(connection, site, page, resolvedPlugins)
}

// The collection already supplies the full edit record. Render at most five pages
// concurrently and release each batch before reading the next one.
async function* scanPageDetails(
  connection: WordpressClientConnection,
  site: WordpressSiteContext,
  plugins: string[] | null,
): AsyncGenerator<WordpressPageDetailDto> {
  for await (const pages of pageBatches(connection, site, PAGE_FIELDS)) {
    yield* await mapWithConcurrency(pages, 5, page => renderPageDetail(connection, site, page, plugins))
  }
}

async function renderPageDetail(
  connection: WordpressClientConnection,
  site: WordpressSiteContext,
  page: WordpressRestPage,
  resolvedPlugins: string[] | null,
): Promise<WordpressPageDetailDto> {
  const html = await fetchRenderedPage(connection, site.siteUrl, page.link)
  const schemaBlocks = html ? extractSchemaBlocks(html) : []
  const seo = buildSeoState(page, html, resolvedPlugins)

  return {
    id: page.id,
    slug: page.slug,
    title: stripHtml(page.title?.rendered ?? ''),
    status: page.status,
    modifiedAt: page.modified ?? page.modified_gmt ?? null,
    link: page.link ?? null,
    env: site.env,
    content: page.content?.raw ?? page.content?.rendered ?? '',
    ...(typeof page.featured_media === 'number' && Number.isSafeInteger(page.featured_media) && page.featured_media >= 0
      ? { featuredMedia: page.featured_media }
      : {}),
    seo,
    schemaBlocks,
  }
}

function validateFeaturedMedia(value: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new WordpressApiError('VALIDATION_ERROR', 'featuredMedia must be a non-negative integer', 400)
  }
  return value
}

function normalizeHostForComparison(hostname: string): string {
  return hostname.replace(/\.+$/, '').toLowerCase()
}

function isCanonicalSiteHostMatch(siteHostname: string, candidateHostname: string): boolean {
  const siteHost = normalizeHostForComparison(siteHostname)
  const candidateHost = normalizeHostForComparison(candidateHostname)
  if (siteHost === candidateHost) return true
  if (isLoopbackHostname(siteHost) || isLoopbackHostname(candidateHost)) return false

  const isApexAndWwwPair = (apex: string, wwwHost: string): boolean => (
    !apex.startsWith('www.')
    && apex.includes('.')
    && !apex.startsWith('[')
    && !/^\d+(?:\.\d+)*$/.test(apex)
    && wwwHost === `www.${apex}`
  )

  return isApexAndWwwPair(siteHost, candidateHost) || isApexAndWwwPair(candidateHost, siteHost)
}

function isAllowedSiteRedirectTarget(parsedSite: URL, candidate: URL): boolean {
  if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') return false
  if (candidate.username !== '' || candidate.password !== '') return false
  if (parsedSite.protocol === 'https:' && candidate.protocol !== 'https:') return false
  if (isLoopbackHostname(candidate.hostname) && !isLoopbackHostname(parsedSite.hostname)) return false
  if (candidate.origin === parsedSite.origin) return true
  if (!isCanonicalSiteHostMatch(parsedSite.hostname, candidate.hostname)) return false
  if (candidate.protocol === parsedSite.protocol) {
    return candidate.port === parsedSite.port
  }
  return parsedSite.protocol === 'http:'
    && candidate.protocol === 'https:'
    && parsedSite.port === ''
    && candidate.port === ''
}

function validateUploadedMediaSourceUrl(siteUrl: string, responseUrl: string, rawSourceUrl: unknown): string {
  if (typeof rawSourceUrl !== 'string' || rawSourceUrl.trim().length === 0) {
    throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress media upload response is missing a valid source_url', 502)
  }

  let parsedSite: URL
  let parsedSource: URL
  try {
    parsedSite = new URL(siteUrl)
    parsedSource = new URL(rawSourceUrl.trim())
  } catch {
    throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress media upload response returned an invalid source_url', 502)
  }

  if (parsedSource.protocol !== 'http:' && parsedSource.protocol !== 'https:') {
    throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress media upload response returned an unsupported source_url protocol', 502)
  }
  if (parsedSource.username !== '' || parsedSource.password !== '') {
    throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress media upload response returned a source_url with embedded credentials', 502)
  }
  if (parsedSite.protocol === 'https:' && parsedSource.protocol !== 'https:') {
    throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress media upload response returned a non-HTTPS source_url for an HTTPS site', 502)
  }
  if (isLoopbackHostname(parsedSource.hostname) && !isLoopbackHostname(parsedSite.hostname)) {
    throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress media upload response returned a loopback source_url for a remote site', 502)
  }

  let expectedUrl = parsedSite
  if (responseUrl) {
    let parsedResponse: URL
    try {
      parsedResponse = new URL(responseUrl)
    } catch {
      throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress media upload returned an invalid response URL', 502)
    }
    if (!isAllowedSiteRedirectTarget(parsedSite, parsedResponse)) {
      throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress media upload redirected to an unexpected origin', 502)
    }
    expectedUrl = parsedResponse
  }

  const sameOrigin = parsedSource.origin === expectedUrl.origin
  const upgradedSameHost = expectedUrl.protocol === 'http:'
    && parsedSource.protocol === 'https:'
    && expectedUrl.port === ''
    && parsedSource.port === ''
    && normalizeHostForComparison(parsedSource.hostname) === normalizeHostForComparison(expectedUrl.hostname)

  if (!sameOrigin && !upgradedSameHost) {
    throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress media upload response returned a source_url from an unexpected origin', 502)
  }

  return parsedSource.toString()
}

function parseUploadedMediaResponse(
  raw: unknown,
  siteUrl: string,
  responseUrl: string,
  fallbackMimeType: WordpressMediaMimeType,
): WordpressMediaDto {
  const payload = asRecord(raw)
  if (!payload) {
    throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress media upload returned an invalid JSON payload', 502)
  }

  const id = payload.id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
    throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress media upload response is missing a valid media id', 502)
  }

  const sourceUrl = validateUploadedMediaSourceUrl(siteUrl, responseUrl, payload.source_url)

  let mimeType: string = fallbackMimeType
  if (typeof payload.mime_type === 'string' && payload.mime_type.trim().length > 0) {
    const trimmedMime = payload.mime_type.trim()
    const normalizedMime = trimmedMime.toLowerCase().split(';', 1)[0]!.trim()
    if (!normalizedMime.startsWith('image/') || normalizedMime === 'image/svg+xml' || normalizedMime.includes('svg')) {
      throw new WordpressApiError('UPSTREAM_ERROR', 'WordPress media upload response returned an unsupported or non-image mime_type', 502)
    }
    mimeType = trimmedMime
  }

  let title: string | undefined
  if (typeof payload.title === 'string') {
    const trimmed = payload.title.trim()
    if (trimmed.length > 0) title = trimmed
  } else {
    const titleObj = asRecord(payload.title)
    if (typeof titleObj?.raw === 'string' && titleObj.raw.length > 0) {
      title = titleObj.raw
    } else if (typeof titleObj?.rendered === 'string') {
      const stripped = stripHtml(titleObj.rendered)
      if (stripped.length > 0) title = stripped
    }
  }

  const altText = typeof payload.alt_text === 'string' && payload.alt_text.length > 0
    ? payload.alt_text
    : undefined

  const mediaDetails = asRecord(payload.media_details)
  const width = typeof mediaDetails?.width === 'number' && Number.isSafeInteger(mediaDetails.width) && mediaDetails.width > 0
    ? mediaDetails.width
    : undefined
  const height = typeof mediaDetails?.height === 'number' && Number.isSafeInteger(mediaDetails.height) && mediaDetails.height > 0
    ? mediaDetails.height
    : undefined

  return {
    id,
    sourceUrl,
    mimeType,
    ...(title !== undefined ? { title } : {}),
    ...(altText !== undefined ? { altText } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  }
}

export async function uploadMedia(
  connection: WordpressClientConnection,
  body: WordpressUploadMediaInput,
  env?: WordpressEnv,
): Promise<WordpressMediaDto> {
  const site = resolveEnvironment(connection, env)
  validateConnection(connection, site.siteUrl)

  const validated = validateWordpressMediaBytes(body.data, {
    filename: body.filename,
    mimeType: body.mimeType,
  })
  if (!validated.ok) {
    throw new WordpressApiError('VALIDATION_ERROR', validated.message, 400)
  }

  const formData = new FormData()
  const fileBytes = Uint8Array.from(body.data)
  formData.append('file', new Blob([fileBytes], { type: validated.mimeType }), validated.filename)
  if (body.title !== undefined) {
    formData.append('title', body.title)
  }
  if (body.altText !== undefined) {
    formData.append('alt_text', body.altText)
  }

  // At-most-once write discipline: never auto-retry POST /wp-json/wp/v2/media on
  // timeout or network uncertainty, since the media item may already have been created.
  const { body: created, response } = await fetchJson<WordpressRestMedia>(
    connection,
    site.siteUrl,
    '/wp-json/wp/v2/media',
    {
      method: 'POST',
      body: formData,
    },
    WP_MEDIA_UPLOAD_TIMEOUT_MS,
  )

  const uploaded = parseUploadedMediaResponse(created, site.siteUrl, response.url, validated.mimeType)

  if (
    body.altText !== undefined
    && body.altText.trim().length > 0
    && (uploaded.altText ?? '').trim() !== body.altText.trim()
  ) {
    try {
      const { body: updated, response: updatedResponse } = await fetchJson<WordpressRestMedia>(
        connection,
        site.siteUrl,
        `/wp-json/wp/v2/media/${uploaded.id}`,
        {
          method: 'POST',
          body: JSON.stringify({ alt_text: body.altText }),
        },
      )
      return parseUploadedMediaResponse(updated, site.siteUrl, updatedResponse.url, validated.mimeType)
    } catch (error) {
      const statusCode = error instanceof WordpressApiError ? error.statusCode : 502
      const code = error instanceof WordpressApiError ? error.code : 'UPSTREAM_ERROR'
      throw new WordpressApiError(
        code,
        `Uploaded media #${uploaded.id} (${uploaded.sourceUrl}), but setting alt_text failed: ${describeError(error)}`,
        statusCode,
      )
    }
  }

  return uploaded
}

export async function createPage(
  connection: WordpressClientConnection,
  body: { title: string; slug: string; content: string; status?: string; featuredMedia?: number },
  env?: WordpressEnv,
): Promise<WordpressPageDetailDto> {
  const site = resolveEnvironment(connection, env)
  const payload: Record<string, unknown> = {
    title: body.title,
    slug: body.slug,
    content: body.content,
    status: body.status ?? 'draft',
  }
  if (body.featuredMedia !== undefined) {
    payload.featured_media = validateFeaturedMedia(body.featuredMedia)
  }
  const { body: created } = await fetchJson<WordpressRestPage>(
    connection,
    site.siteUrl,
    '/wp-json/wp/v2/pages',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  )

  // WordPress returns the saved page in edit context. A draft can share a
  // slug with another page, so looking it up again can select the wrong ID.
  return renderPageDetail(connection, site, created, await listActivePlugins(connection, site.env))
}

export async function updatePageBySlug(
  connection: WordpressClientConnection,
  slug: string,
  body: { title?: string; slug?: string; content?: string; status?: string; featuredMedia?: number },
  env?: WordpressEnv,
): Promise<WordpressPageDetailDto> {
  const site = resolveEnvironment(connection, env)
  const payload: Record<string, unknown> = {}
  if (body.title !== undefined) payload.title = body.title
  if (body.slug !== undefined) payload.slug = body.slug
  if (body.content !== undefined) payload.content = body.content
  if (body.status !== undefined) payload.status = body.status
  if (body.featuredMedia !== undefined) {
    payload.featured_media = validateFeaturedMedia(body.featuredMedia)
  }
  const page = await getPageBySlug(connection, slug, site.env)
  const { body: updated } = await fetchJson<WordpressRestPage>(
    connection,
    site.siteUrl,
    `/wp-json/wp/v2/pages/${page.id}`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  )

  return renderPageDetail(connection, site, updated, await listActivePlugins(connection, site.env))
}

function encodeNoindexValue(key: string, value: boolean): unknown {
  if (key === 'rank_math_robots') {
    return value ? ['noindex'] : ['index']
  }
  return value ? '1' : '0'
}

export async function setSeoMeta(
  connection: WordpressClientConnection,
  slug: string,
  body: { title?: string; description?: string; noindex?: boolean },
  env?: WordpressEnv,
): Promise<WordpressPageDetailDto> {
  const site = resolveEnvironment(connection, env)
  const plugins = await listActivePlugins(connection, site.env)
  const page = await getPageBySlug(connection, slug, site.env)
  const writeTargets = resolveSeoWriteTargets(page.meta, plugins)
  if (writeTargets.length === 0 || !page.meta) {
    throw new WordpressApiError('UNSUPPORTED', 'This WordPress site does not expose writable SEO meta fields through REST. Update the meta manually in WordPress.', 400)
  }

  const patch: Record<string, unknown> = {}
  for (const target of SEO_TARGETS) {
    if (body.title != null && writeTargets.includes(target.titleKey)) patch[target.titleKey] = body.title
    if (body.description != null && writeTargets.includes(target.descriptionKey)) patch[target.descriptionKey] = body.description
    if (body.noindex != null && writeTargets.includes(target.noindexKey)) {
      patch[target.noindexKey] = encodeNoindexValue(target.noindexKey, body.noindex)
    }
  }

  if (Object.keys(patch).length === 0) {
    throw new WordpressApiError('UNSUPPORTED', 'No writable REST-exposed SEO fields matched the requested update.', 400)
  }

  await fetchJson<WordpressRestPage>(
    connection,
    site.siteUrl,
    `/wp-json/wp/v2/pages/${page.id}`,
    {
      method: 'POST',
      body: JSON.stringify({
        meta: {
          ...(page.meta ?? {}),
          ...patch,
        },
      }),
    },
  )

  return getPageDetail(connection, slug, site.env, plugins)
}

export type SeoWriteStrategy = { strategy: 'plugin' | 'manual'; plugins: string[] | null }

export async function detectSeoWriteStrategy(
  connection: WordpressClientConnection,
  env?: WordpressEnv,
): Promise<SeoWriteStrategy> {
  const site = resolveEnvironment(connection, env)
  const plugins = await listActivePlugins(connection, site.env)
  const pages = await listPages(connection, site.env)
  if (pages.length === 0) {
    return { strategy: 'manual', plugins }
  }

  const samplePage = await getPageBySlug(connection, pages[0]!.slug, site.env)
  const writeTargets = resolveSeoWriteTargets(samplePage.meta, plugins)
  return {
    strategy: writeTargets.length > 0 ? 'plugin' : 'manual',
    plugins,
  }
}

function buildManualMetaAssist(
  siteUrl: string,
  slug: string,
  link: string | null | undefined,
  meta: { title?: string; description?: string; noindex?: boolean },
): WordpressManualAssistDto {
  const fields: string[] = []
  if (meta.title != null) fields.push(`Title: ${meta.title}`)
  if (meta.description != null) fields.push(`Description: ${meta.description}`)
  if (meta.noindex != null) fields.push(`Noindex: ${meta.noindex}`)
  return {
    manualRequired: true,
    targetUrl: link ?? `${siteUrl}/${slug}`,
    adminUrl: `${siteUrl}/wp-admin/`,
    content: fields.join('\n'),
    nextSteps: [
      `Open the WordPress editor for page "${slug}".`,
      'Install an SEO plugin (Yoast SEO, Rank Math, or AIOSEO) to manage meta fields via REST, or set the values manually in the page editor.',
      'Apply the meta values listed above.',
      'Publish/update the page.',
    ],
  }
}

export interface BulkMetaEntry {
  slug: string
  title?: string
  description?: string
  noindex?: boolean
}

export async function bulkSetSeoMeta(
  connection: WordpressClientConnection,
  entries: BulkMetaEntry[],
  env?: WordpressEnv,
): Promise<WordpressBulkMetaResultDto> {
  const site = resolveEnvironment(connection, env)
  const { strategy, plugins } = await detectSeoWriteStrategy(connection, site.env)

  const results = await mapWithConcurrency<BulkMetaEntry, WordpressBulkMetaEntryResultDto>(
    entries,
    3,
    async (entry) => {
      try {
        const page = await getPageBySlug(connection, entry.slug, site.env)

        if (strategy === 'manual') {
          return {
            slug: entry.slug,
            status: 'manual',
            manualAssist: buildManualMetaAssist(
              site.siteUrl,
              entry.slug,
              page.link,
              entry,
            ),
          }
        }

        const writeTargets = resolveSeoWriteTargets(page.meta, plugins)
        if (writeTargets.length === 0 || !page.meta) {
          return {
            slug: entry.slug,
            status: 'manual',
            manualAssist: buildManualMetaAssist(
              site.siteUrl,
              entry.slug,
              page.link,
              entry,
            ),
          }
        }

        const patch: Record<string, unknown> = {}
        for (const target of SEO_TARGETS) {
          if (entry.title != null && writeTargets.includes(target.titleKey)) patch[target.titleKey] = entry.title
          if (entry.description != null && writeTargets.includes(target.descriptionKey)) patch[target.descriptionKey] = entry.description
          if (entry.noindex != null && writeTargets.includes(target.noindexKey)) {
            patch[target.noindexKey] = encodeNoindexValue(target.noindexKey, entry.noindex)
          }
        }

        if (Object.keys(patch).length === 0) {
          return {
            slug: entry.slug,
            status: 'manual',
            manualAssist: buildManualMetaAssist(
              site.siteUrl,
              entry.slug,
              page.link,
              entry,
            ),
          }
        }

        await fetchJson<WordpressRestPage>(
          connection,
          site.siteUrl,
          `/wp-json/wp/v2/pages/${page.id}`,
          {
            method: 'POST',
            body: JSON.stringify({
              meta: { ...(page.meta ?? {}), ...patch },
            }),
          },
        )

        return { slug: entry.slug, status: 'applied' }
      } catch (error) {
        if (error instanceof WordpressApiError && error.code === 'NOT_FOUND') {
          return { slug: entry.slug, status: 'skipped', error: `Page "${entry.slug}" not found` }
        }
        return {
          slug: entry.slug,
          status: 'skipped',
          error: describeError(error),
        }
      }
    },
  )

  return { env: site.env, strategy, results }
}

const CANONRY_SCHEMA_START = '<!-- canonry:schema:start -->'
const CANONRY_SCHEMA_END = '<!-- canonry:schema:end -->'

export function stripCanonrySchema(content: string): string {
  const regex = new RegExp(
    `${escapeRegExp(CANONRY_SCHEMA_START)}[\\s\\S]*?${escapeRegExp(CANONRY_SCHEMA_END)}`,
    'g',
  )
  return content.replace(regex, '').replace(/\n{3,}/g, '\n\n').trim()
}

export function injectCanonrySchema(content: string, schemas: Record<string, unknown>[]): string {
  if (schemas.length === 0) return content
  const blocks = schemas
    .map((schema) => `<script type="application/ld+json">${JSON.stringify(schema).replace(/<\//g, '<\\/')}</script>`)
    .join('\n')
  const injection = `\n\n${CANONRY_SCHEMA_START}\n${blocks}\n${CANONRY_SCHEMA_END}`
  const stripped = stripCanonrySchema(content)
  return stripped + injection
}

async function verifySchemaInjection(
  connection: WordpressClientConnection,
  slug: string,
  env: WordpressEnv,
): Promise<boolean> {
  const page = await getPageBySlug(connection, slug, env)
  const raw = page.content?.raw ?? page.content?.rendered ?? ''
  return raw.includes(CANONRY_SCHEMA_START)
}

export async function deploySchema(
  connection: WordpressClientConnection,
  slug: string,
  schemas: Record<string, unknown>[],
  env?: WordpressEnv,
): Promise<WordpressSchemaDeployEntryResultDto> {
  const site = resolveEnvironment(connection, env)
  try {
    const page = await getPageBySlug(connection, slug, site.env)
    const currentContent = page.content?.raw ?? page.content?.rendered ?? ''
    const updatedContent = injectCanonrySchema(currentContent, schemas)

    await fetchJson<WordpressRestPage>(
      connection,
      site.siteUrl,
      `/wp-json/wp/v2/pages/${page.id}`,
      {
        method: 'POST',
        body: JSON.stringify({ content: updatedContent }),
      },
    )

    const persisted = await verifySchemaInjection(connection, slug, site.env)
    if (!persisted) {
      return {
        slug,
        status: 'stripped',
        // The write was accepted but the user's role cannot keep <script>
        // tags: a permission to grant, not a call to retry.
        code: BatchItemErrorCodes.FORBIDDEN,
        schemasInjected: schemas.map((s) => typeof s['@type'] === 'string' ? s['@type'] : 'Unknown'),
        manualAssist: {
          manualRequired: true,
          targetUrl: page.link ?? `${site.siteUrl}/${slug}`,
          adminUrl: `${site.siteUrl}/wp-admin/`,
          content: schemas.map((s) => JSON.stringify(s, null, 2)).join('\n\n'),
          nextSteps: [
            `WordPress stripped the schema <script> tags for page "${slug}". The connected user likely lacks the unfiltered_html capability.`,
            'Grant the user Administrator or Super Admin role, or add the schema manually in the page editor or via a schema plugin.',
            'Paste the JSON-LD blocks provided above.',
          ],
        },
      }
    }

    return {
      slug,
      status: 'deployed',
      schemasInjected: schemas.map((s) => typeof s['@type'] === 'string' ? s['@type'] : 'Unknown'),
    }
  } catch (error) {
    if (error instanceof WordpressApiError && error.code === 'NOT_FOUND') {
      return { slug, status: 'skipped', error: `Page "${slug}" not found`, code: BatchItemErrorCodes.NOT_FOUND }
    }
    return {
      slug,
      status: 'failed',
      error: describeError(error),
      code: (connection.itemErrorCode ?? batchItemErrorCode)(error),
    }
  }
}

export async function deploySchemaFromProfile(
  connection: WordpressClientConnection,
  profile: SchemaProfileFile,
  env?: WordpressEnv,
): Promise<WordpressSchemaDeployResultDto> {
  const site = resolveEnvironment(connection, env)

  const slugEntries = Object.entries(profile.pages)
  const results = await mapWithConcurrency<
    [string, SchemaPageEntry[]],
    WordpressSchemaDeployEntryResultDto
  >(
    slugEntries,
    3,
    async ([slug, entries]) => {
      const parsed = entries.map(parseSchemaPageEntry)
      const unsupported = parsed.filter((p) => !isSupportedSchemaType(p.type))
      if (unsupported.length > 0) {
        return {
          slug,
          status: 'failed',
          error: `Unsupported schema type(s): ${unsupported.map((u) => u.type).join(', ')}`,
          code: BatchItemErrorCodes.VALIDATION_ERROR,
        }
      }

      const schemas = parsed.map((p) => generateSchema(p.type, profile.business, { faqs: p.faqs }))
      return deploySchema(connection, slug, schemas, site.env)
    },
  )

  return { env: site.env, results }
}

export async function getSchemaStatus(
  connection: WordpressClientConnection,
  env?: WordpressEnv,
): Promise<WordpressSchemaStatusResultDto> {
  const site = resolveEnvironment(connection, env)
  const statusPages: WordpressSchemaStatusPageDto[] = []
  for await (const page of scanPageDetails(connection, site, null)) {
    const rawContent = page.content
    const hasCanonryMarker = rawContent.includes(CANONRY_SCHEMA_START)

    const allSchemaTypes = page.schemaBlocks.map((b) => b.type)
    const canonrySchemas: string[] = []
    const thirdPartySchemas: string[] = []

    if (hasCanonryMarker) {
      const markerRegex = new RegExp(
        `${escapeRegExp(CANONRY_SCHEMA_START)}([\\s\\S]*?)${escapeRegExp(CANONRY_SCHEMA_END)}`,
      )
      const match = markerRegex.exec(rawContent)
      if (match?.[1]) {
        const jsonLdRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
        let jsonMatch: RegExpExecArray | null
        while ((jsonMatch = jsonLdRegex.exec(match[1])) !== null) {
          try {
            const parsed = JSON.parse(jsonMatch[1]!.trim()) as Record<string, unknown>
            canonrySchemas.push(typeof parsed['@type'] === 'string' ? parsed['@type'] : 'Unknown')
          } catch {
            // ignore
          }
        }
      }
    }

    // Count-based subtraction: each canonry schema type accounts for one
    // occurrence in allSchemaTypes; remaining occurrences are third-party
    const canonryCounts = new Map<string, number>()
    for (const t of canonrySchemas) {
      canonryCounts.set(t, (canonryCounts.get(t) ?? 0) + 1)
    }
    for (const schemaType of allSchemaTypes) {
      const remaining = canonryCounts.get(schemaType) ?? 0
      if (remaining > 0) {
        canonryCounts.set(schemaType, remaining - 1)
      } else {
        thirdPartySchemas.push(schemaType)
      }
    }

    statusPages.push({
      slug: page.slug,
      title: page.title,
      canonrySchemas,
      thirdPartySchemas,
      hasCanonrySchema: hasCanonryMarker,
    })
  }

  return { env: site.env, pages: statusPages }
}

export async function getLlmsTxt(
  connection: WordpressClientConnection,
  env?: WordpressEnv,
): Promise<WordpressLlmsTxtDto> {
  const site = resolveEnvironment(connection, env)
  const url = `${site.siteUrl}/llms.txt`
  return {
    env: site.env,
    url,
    content: await fetchText(connection, url),
  }
}

export async function buildManualLlmsTxtUpdate(
  connection: WordpressClientConnection,
  content: string,
  env?: WordpressEnv,
): Promise<WordpressManualAssistDto> {
  const site = resolveEnvironment(connection, env)
  return {
    manualRequired: true,
    targetUrl: `${site.siteUrl}/llms.txt`,
    adminUrl: `${site.siteUrl}/wp-admin/`,
    content,
    nextSteps: [
      `Open your hosting file manager or SSH session for ${site.siteUrl}.`,
      'Create or update the file llms.txt at the site root.',
      'Paste the generated content exactly as provided.',
      'Reload /llms.txt in a browser to confirm the file is publicly reachable.',
    ],
  }
}

export async function getPageSchema(
  connection: WordpressClientConnection,
  slug: string,
  env?: WordpressEnv,
): Promise<WordpressPageSchemaDto> {
  const detail = await getPageDetail(connection, slug, env, null)
  return {
    env: detail.env,
    slug: detail.slug,
    blocks: detail.schemaBlocks,
  }
}

export async function buildManualSchemaUpdate(
  connection: WordpressClientConnection,
  slug: string,
  body: { type?: string; json: string },
  env?: WordpressEnv,
): Promise<WordpressManualAssistDto> {
  const site = resolveEnvironment(connection, env)
  const page = await getPageBySlug(connection, slug, site.env)
  return {
    manualRequired: true,
    targetUrl: page.link ?? `${site.siteUrl}/${slug}`,
    adminUrl: `${site.siteUrl}/wp-admin/`,
    content: body.json,
    nextSteps: [
      `Open the WordPress editor or theme/plugin settings for ${page.slug}.`,
      `Add the ${body.type ?? 'custom'} JSON-LD block to the page or the site-level schema tool you use.`,
      'Publish/update the page and refresh the public URL to confirm the JSON-LD block is rendered.',
    ],
  }
}

interface WordpressAuditFlags {
  noindex: boolean
  thinContent: boolean
  missingTitle: boolean
  missingDescription: boolean
  missingSchema: boolean
}

function wordpressAuditFlags(
  status: string,
  seo: { noindex: boolean | null; title: string | null; description: string | null },
  words: number,
  schemas: number,
): WordpressAuditFlags {
  return {
    noindex: status === 'publish' && seo.noindex === true,
    thinContent: words < THIN_CONTENT_WORD_COUNT,
    missingTitle: seo.title === null || seo.title === '',
    missingDescription: seo.description === null || seo.description === '',
    missingSchema: schemas === 0,
  }
}

export async function runAudit(
  connection: WordpressClientConnection,
  env?: WordpressEnv,
): Promise<WordpressAuditDto> {
  const site = resolveEnvironment(connection, env)
  const plugins = await listActivePlugins(connection, site.env)
  const auditPages: WordpressAuditPageDto[] = []
  const allIssues: WordpressAuditIssueDto[] = []

  for await (const page of scanPageDetails(connection, site, plugins)) {
    const issues: WordpressAuditIssueDto[] = []
    const wordCount = computeWordCount(page.content)
    const issuesFound = wordpressAuditFlags(page.status, page.seo, wordCount, page.schemaBlocks.length)
    const schemaPresent = !issuesFound.missingSchema

    if (issuesFound.noindex) {
      issues.push({
        slug: page.slug,
        severity: 'high',
        code: 'noindex',
        message: 'Published page is marked noindex.',
      })
    }
    if (issuesFound.missingTitle) {
      issues.push({
        slug: page.slug,
        severity: 'medium',
        code: 'missing-seo-title',
        message: 'Rendered page title is missing.',
      })
    }
    if (issuesFound.missingDescription) {
      issues.push({
        slug: page.slug,
        severity: 'medium',
        code: 'missing-meta-description',
        message: 'Rendered meta description is missing.',
      })
    }
    if (issuesFound.missingSchema) {
      issues.push({
        slug: page.slug,
        severity: 'medium',
        code: 'missing-schema',
        message: 'No JSON-LD schema was detected on the rendered page.',
      })
    }
    if (issuesFound.thinContent) {
      issues.push({
        slug: page.slug,
        severity: 'low',
        code: 'thin-content',
        message: `Page content is thin (${wordCount} words; target at least ${THIN_CONTENT_WORD_COUNT}).`,
      })
    }

    auditPages.push({
      slug: page.slug,
      title: page.title,
      status: page.status,
      wordCount,
      seo: page.seo,
      schemaPresent,
      issues,
    })
    allIssues.push(...issues)
  }

  const severityWeight = { high: 0, medium: 1, low: 2 } as const
  allIssues.sort((a: WordpressAuditIssueDto, b: WordpressAuditIssueDto) => {
    return severityWeight[a.severity] - severityWeight[b.severity] || a.slug.localeCompare(b.slug)
  })

  return {
    env: site.env,
    pages: auditPages,
    issues: allIssues,
  }
}

export async function diffPageAcrossEnvironments(
  connection: WordpressClientConnection,
  slug: string,
): Promise<WordpressDiffDto> {
  if (!connection.stagingUrl) {
    throw new WordpressApiError('VALIDATION_ERROR', 'No staging URL configured for this project. Reconnect with --staging-url before using diff.', 400)
  }

  const [live, staging] = await Promise.all([
    getPageDetail(connection, slug, 'live'),
    getPageDetail(connection, slug, 'staging'),
  ])
  const liveContentHash = contentHash(live.content)
  const stagingContentHash = contentHash(staging.content)
  const liveDiff: WordpressDiffPageDto = {
    ...live,
    contentHash: liveContentHash,
    contentSnippet: buildSnippet(live.content),
  }
  const stagingDiff: WordpressDiffPageDto = {
    ...staging,
    contentHash: stagingContentHash,
    contentSnippet: buildSnippet(staging.content),
  }
  const differences = {
    title: live.title !== staging.title,
    slug: live.slug !== staging.slug,
    content: liveContentHash !== stagingContentHash,
    seoTitle: live.seo.title !== staging.seo.title,
    seoDescription: live.seo.description !== staging.seo.description,
    noindex: live.seo.noindex !== staging.seo.noindex,
    schema: JSON.stringify(live.schemaBlocks) !== JSON.stringify(staging.schemaBlocks),
  }

  return {
    slug,
    live: liveDiff,
    staging: stagingDiff,
    hasDifferences: Object.values(differences).some(Boolean),
    differences,
  }
}

export async function buildManualStagingPush(
  connection: WordpressClientConnection,
): Promise<WordpressManualAssistDto> {
  const plugins = await listActivePlugins(connection, 'live') ?? []
  const wpStagingActive = plugins.some((plugin: string) => plugin.includes('wp-staging'))
  return {
    manualRequired: true,
    targetUrl: getWpStagingAdminUrl(connection.url),
    adminUrl: getWpStagingAdminUrl(connection.url),
    content: JSON.stringify({
      liveUrl: connection.url,
      stagingUrl: connection.stagingUrl ?? null,
      wpStagingActive,
    }, null, 2),
    nextSteps: [
      'Open the WP STAGING admin page on the live site.',
      wpStagingActive
        ? 'Review the staging site snapshot you want to push and use the plugin UI to start the push-to-live workflow.'
        : 'Confirm the WP STAGING plugin is installed and active before attempting a push-to-live operation.',
      'Complete the plugin confirmation steps in wp-admin and verify the live site after the push finishes.',
    ],
  }
}

export function parseEnv(value: unknown): WordpressEnv | undefined {
  if (typeof value !== 'string') return undefined
  const parsed = wordpressEnvSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
