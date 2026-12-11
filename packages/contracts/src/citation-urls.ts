import { z } from 'zod'
import { findOwnedUrlPrefix } from './url-normalize.js'
import { metricsWindowSchema } from './analytics.js'
import { queryClassFilterSchema } from './query-class.js'
import { sourceCategorySchema, type SourceCategory } from './source-categories.js'

/**
 * Tracking and share parameters that name the click, never the page. Kept
 * apart from url-normalize's list on purpose: that list drops `v`, and a
 * YouTube page is named by its `?v=`.
 */
const CITED_URL_TRACKING_KEYS: ReadonlySet<string> = new Set([
  'fbclid', 'gclid', 'msclkid', 'ttclid', 'li_fat_id', 'igshid', 'yclid', 'dclid', 'gbraid',
  'wbraid', 'bingid', 'srsltid', 'mc_cid', 'mc_eid', '_ga', '_gl', 'share_id', 'rdt', 'si',
])

/** A cited link's host, written the way the cited-URL read compares hosts: lowercase, no `www.`, `m.` or `old.`. */
export function citedUrlHost(value: string): string | null {
  const trimmed = value.trim().toLowerCase()
  if (!trimmed) return null
  let host: string
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`).hostname
  } catch {
    return null
  }
  return host.replace(/^(?:www|m|old)\./, '') || null
}

const YOUTUBE_VIDEO_HOSTS: ReadonlySet<string> = new Set(['youtube.com', 'music.youtube.com', 'youtube-nocookie.com'])

/**
 * The video a YouTube link names, or null when it names none. `host` is
 * lowercase without `www.` or `m.`, `path` has no trailing slash. Covers
 * `watch?v=`, `youtu.be/<id>`, `/shorts/<id>`, `/embed/<id>`, `/live/<id>` and
 * `/v/<id>`. An id is 11 characters; `/embed/videoseries` is a playlist player.
 */
export function youtubeVideoId(host: string, path: string, params: URLSearchParams): string | null {
  let id: string | null = null
  if (host === 'youtu.be') {
    id = path.split('/')[1] ?? null
  } else if (YOUTUBE_VIDEO_HOSTS.has(host)) {
    id = path === '/watch' ? params.get('v') : /^\/(?:shorts|embed|live|v)\/([^/]+)$/.exec(path)?.[1] ?? null
  }
  return id !== null && id !== 'videoseries' && /^[\w-]{11}$/.test(id) ? id : null
}

/**
 * One cited page, as the cited-URL read groups it. Two links to the same page
 * written differently count as one URL:
 * - the scheme becomes https, the host is lowercased and loses `www.`, `m.`
 *   and `old.` (so old.reddit.com and www.reddit.com are one site);
 * - the fragment, a trailing slash, `utm_*` and other click and share
 *   parameters (`gclid`, `srsltid`, `share_id`, ...) are dropped, while every
 *   other parameter is kept, because some pages are named by one (YouTube's `?v=`);
 * - a Reddit thread keeps only `/r/<sub>/comments/<id>`, lowercased, because
 *   engines cite the same thread with and without its title slug;
 * - a YouTube video becomes `youtube.com/watch?v=<id>`, whether the link is a
 *   watch page with extra parameters, a `youtu.be` link, a Short, an embed or
 *   a live link (see `youtubeVideoId`).
 * Returns null for a value that is not an http(s) URL.
 */
export function canonicalCitedUrl(value: string, ownedUrlPrefixes: readonly string[] = []): string | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase().replace(/^(?:www|m|old)\./, '')
  let path = url.pathname.replace(/\/+$/, '')
  const reddit = /^\/r\/([^/]+)\/comments\/([a-z0-9]+)/i.exec(path)
  if ((host === 'reddit.com' || host.endsWith('.reddit.com')) && reddit) {
    path = `/r/${reddit[1]!.toLowerCase()}/comments/${reddit[2]!.toLowerCase()}`
  }
  const video = youtubeVideoId(host, path, url.searchParams)
  if (video && !ownedUrlPrefixes.length) return `https://youtube.com/watch?v=${video}`
  const params = [...url.searchParams.entries()]
    .filter(([key]) => !/^utm_/i.test(key) && !CITED_URL_TRACKING_KEYS.has(key.toLowerCase()))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const query = params.length > 0 ? `?${new URLSearchParams(params).toString()}` : ''
  const grouped = video ? `https://youtube.com/watch?v=${video}` : `https://${host}${path}${query}`
  // Collapsing m./old. hosts, Reddit slugs or video paths must never
  // merge a project's page with a different owner's URL.
  if (ownedUrlPrefixes.length && findOwnedUrlPrefix(value, ownedUrlPrefixes) !== findOwnedUrlPrefix(grouped, ownedUrlPrefixes)) {
    // Keep the exact authority, including any non-default port. The matcher
    // already ignores one www. label. Removing another could claim a sibling.
    const original = `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}${query}`
    return findOwnedUrlPrefix(original, ownedUrlPrefixes) === findOwnedUrlPrefix(value, ownedUrlPrefixes) ? original : null
  }
  return grouped
}

/** What the read's `category` accepts: one source category or a comma-separated list. */
export const CITATION_URL_CATEGORY_HINT = `one or more (comma-separated) of: ${sourceCategorySchema.options.join(', ')}`

/** Parses `category`: each category once, in the order given, or null when empty or unknown. */
export function parseCitationUrlCategories(value: string): SourceCategory[] | null {
  const categories: SourceCategory[] = []
  for (const member of value.split(',').map((part) => part.trim()).filter(Boolean)) {
    const parsed = sourceCategorySchema.safeParse(member)
    if (!parsed.success) return null
    if (!categories.includes(parsed.data)) categories.push(parsed.data)
  }
  return categories.length > 0 ? categories : null
}

export const citationUrlSortSchema = z.enum(['answers', 'newest'])
export type CitationUrlSort = z.infer<typeof citationUrlSortSchema>

export const CITATION_URLS_DEFAULT_LIMIT = 100
export const CITATION_URLS_MAX_LIMIT = 1000

export const citationUrlEntrySchema = z.object({
  /** The page, written one way (see `canonicalCitedUrl`). */
  url: z.string(),
  /** Host without `www.`. */
  domain: z.string(),
  category: sourceCategorySchema,
  label: z.string(),
  /** Answers in scope that cite this page; one credit per answer however often it links it. Pools both query classes unless `queryClass` names one. */
  answers: z.number().int().nonnegative(),
  /** Of those answers, how many mention the brand in their text. */
  answersMentioned: z.number().int().nonnegative(),
  /** Of those answers, how many were never checked for a mention (no stored text). Never read these as not mentioned. */
  answersMentionUnchecked: z.number().int().nonnegative(),
  /** Answers citing the page, per engine. */
  providers: z.record(z.string(), z.number().int().nonnegative()),
  /** Every tracked query whose answers cite the page, most answers first. */
  queries: z.array(z.object({
    query: z.string(),
    answers: z.number().int().nonnegative(),
  })),
  /** Sweeps in scope that cite the page. A multi-location sweep is one sweep. */
  sweeps: z.number().int().nonnegative(),
  /** First sweep in scope that cited the page. "First" means within the window: read window=all for all history. */
  firstSeenAt: z.string(),
  firstRunId: z.string(),
  lastSeenAt: z.string(),
  lastRunId: z.string(),
  /**
   * True when the latest sweep in scope cites the page, no earlier sweep in
   * scope did, and an earlier sweep in scope captured pages at all. Without
   * that earlier sweep there is nothing to be new against, so it stays false.
   */
  newInLatest: z.boolean(),
  /** True when the latest sweep in scope cites the page. */
  citedInLatest: z.boolean(),
})
export type CitationUrlEntry = z.infer<typeof citationUrlEntrySchema>

export const citationUrlsResponseSchema = z.object({
  filters: z.object({
    window: metricsWindowSchema,
    /** Host filter: the host or any subdomain of it. */
    domain: z.string().nullable(),
    categories: z.array(sourceCategorySchema),
    provider: z.string().nullable(),
    queryClass: queryClassFilterSchema,
    /** Only answers to this query, matched on its exact text whatever the case; null for every query. */
    query: z.string().nullable(),
    newInLatest: z.boolean(),
    sort: citationUrlSortSchema,
  }),
  /** The latest sweep in scope, or null when no sweep is. A multi-location sweep is one sweep. */
  latestRun: z.object({ id: z.string(), createdAt: z.string() }).nullable(),
  /** Sweeps in scope: completed or partial, never probes, inside the window. */
  runCount: z.number().int().nonnegative(),
  /**
   * Answers in scope whose engine returns sources and whose pages were
   * captured. An engine that returns none is left out, as in the sources read.
   * With `query`, only that query's answers: zero means none of its answers is
   * counted here (none stored in scope, or none with captured pages), never
   * that its answers cite nothing.
   */
  answerTotal: z.number().int().nonnegative(),
  /** Sweeps in scope with at least one answer whose pages were captured. Pages were first captured in August 2026. */
  sweepsWithPages: z.number().int().nonnegative(),
  /** Answers stored before page capture existed: their pages are unknown, never "cited nothing". Left out of every count. */
  answersPagesNotCaptured: z.number().int().nonnegative(),
  /** Answers whose page capture was partial or failed. Their captured pages count; a page they missed may read as new later. */
  answersPagesIncomplete: z.number().int().nonnegative(),
  /** Answers left out because their question has no class for `queryClass`. */
  unclassifiedAnswers: z.number().int().nonnegative(),
  /** Pages that match, across all pages. */
  total: z.number().int().nonnegative(),
  returned: z.number().int().nonnegative(),
  /** True when another page follows; read it with `nextCursor`. */
  truncated: z.boolean(),
  /** Pass as `cursor`, with the same filters, for the next page; null on the last page. */
  nextCursor: z.string().nullable(),
  urls: z.array(citationUrlEntrySchema),
})
export type CitationUrlsResponse = z.infer<typeof citationUrlsResponseSchema>
