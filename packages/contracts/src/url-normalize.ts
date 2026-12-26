/**
 * URL path canonicalization. Used to give every captured URL a stable
 * identity for joins, aggregation, and de-duplication. The strip-list is
 * deliberately conservative: only parameters that we know don't change the
 * page identity are removed.
 */

import { z } from 'zod'
import { LinkifyIt } from 'linkify-it'
import tlds from 'tlds'
import { getDomain, getDomainWithoutSuffix, getHostname, parse as parseDomain } from 'tldts'
import { VERTEX_AI_SEARCH_PROXY_DOMAIN } from './ai-engines.js'
import { compareText } from './text-order.js'

const DOMAIN_PARSE_OPTIONS = { allowPrivateDomains: true } as const
// Hostname-only dashboard reads can drop the prose matcher and its TLD list.
const LINKIFY = /* @__PURE__ */ (() => new LinkifyIt({ fuzzyLink: true, fuzzyEmail: false }).tlds(tlds))()

const TRACKING_KEYS: ReadonlySet<string> = new Set([
  // Click identifiers
  'fbclid',
  'gclid',
  'msclkid',
  'ttclid',
  'li_fat_id',
  'igshid',
  'yclid',
  'dclid',
  'gbraid',
  'wbraid',
  'bingid',
  // Mailchimp
  'mc_cid',
  'mc_eid',
  // Google Analytics linkers
  '_ga',
  '_gl',
  // Google Tag Manager debug
  'gtm_latency',
  'gtm_debug',
])

const NON_IDENTITY_KEYS: ReadonlySet<string> = new Set([
  // WordPress internal noise
  'preview',
  'preview_id',
  'preview_nonce',
  '_thumbnail_id',
  // Common cache-busters/versioning
  'v',
  'ver',
  'version',
])

interface QueryPair {
  key: string
  /** null for flag-style params with no `=` (e.g. `?flag`); '' for `?flag=` */
  value: string | null
}

function isTrackingQueryKey(key: string): boolean {
  return TRACKING_KEYS.has(key) || key.startsWith('utm_')
}

// Classify names independently of the stored spelling of a key or value.
// Empty separators are not flags. A keyless value such as "?=uk" is data.
function keepQueryPair({ key, value }: QueryPair, landingPage: boolean): boolean {
  if (!key && value === null) return false
  if (isTrackingQueryKey(decodePercentEscapes(key).toLowerCase())) return false
  return !landingPage || !NON_IDENTITY_KEYS.has(key)
}

function parseQuery(query: string): QueryPair[] {
  if (query === '') return []
  return query.split('&').map((pair) => {
    const eq = pair.indexOf('=')
    if (eq === -1) return { key: pair, value: null }
    return { key: pair.slice(0, eq), value: pair.slice(eq + 1) }
  })
}

function encodeQuery(pairs: readonly QueryPair[]): string {
  return pairs.map((p) => (p.value === null ? p.key : `${p.key}=${p.value}`)).join('&')
}

/** Decode one layer without letting stray percent signs or malformed UTF-8 hide other escapes. */
export function decodePercentEscapes(value: string): string {
  if (!value.includes('%')) return value
  return new URLSearchParams('v=' + value.replaceAll('+', '%2B').replaceAll('&', '%26')).get('v') ?? value
}

/** Keep the original query order and encoding when removing known tracking parameters. */
export function stripTrackingUrlQuery(url: URL): string {
  const pairs = parseQuery(url.search.slice(1)).filter(pair => keepQueryPair(pair, false))
  return pairs.length ? '?' + encodeQuery(pairs) : ''
}

function collapseRootIndex(path: string): string {
  if (path === '/index.html' || path === '/index.php') return '/'
  return path
}

function dropTrailingSlash(path: string): string {
  if (path.length > 1 && path.endsWith('/')) {
    return path.replace(/\/+$/, '')
  }
  return path
}

// Slugs can legitimately end in a parenthetical qualifier. Remove only
// surplus closing punctuation from a copied link, preserving matched pairs.
function cleanLandingSlug(path: string): string {
  const slug = dropTrailingSlash(path)
  if (!slug || slug === '/)') return '/'
  const suffix = /[a-z0-9][).]+$/i.exec(slug)
  if (!suffix) return slug
  let open = 0
  let end = suffix.index + 1
  for (let i = 0; i < slug.length; i++) {
    if (slug[i] === '(') open++
    if (slug[i] === ')' && open > 0) {
      open--
      if (i >= end) end = i + 1
    }
  }
  return slug.slice(0, end)
}

/** Strip URL credentials, query and fragment before displaying or auditing an endpoint. */
export function redactUrlPrivateFields(value: string | null | undefined): { url: string; redacted: boolean } | null {
  if (!value) return null
  try {
    const url = new URL(value)
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return null
    const redacted = Boolean(url.username || url.password || url.search || url.hash)
    if (!redacted) return { url: value, redacted: false }
    url.username = ''
    url.password = ''
    url.search = ''
    url.hash = ''
    return { url: url.toString(), redacted: true }
  } catch {
    return null
  }
}

/**
 * Extract the normalized host from a URL or bare hostname: lowercased, with a
 * leading `www.` stripped and the scheme/path/query discarded. Accepts both
 * full URLs (`https://www.Example.com/x`) and bare hosts (`Example.com`).
 * Returns null when the input is empty or can't be parsed as a URL. This is the
 * canonical host extractor for grouping/deduping by registrable-ish host.
 */
export function hostOf(value: string | null | undefined): string | null {
  if (value == null) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const hostname = getHostname(trimmed)
  return hostname ? hostname.replace(/^www\./i, '').toLowerCase() : null
}

/** A bare DNS hostname, preserving www and every other label for exact-host scope. */
export function normalizeHostname(input: string): string | null {
  const value = input.trim()
  if (!value || /[\s/\\:@?#%]/.test(value) || value.endsWith('.')) return null
  try {
    const host = new URL(`https://${value}`).hostname.toLowerCase()
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.length > 253 || host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null
    return host
  } catch {
    return null
  }
}

/**
 * Reduce a URL or hostname to its registrable domain (eTLD+1) using the
 * maintained Public Suffix List bundled by `tldts`. Private suffixes are
 * enabled so independently-owned sites such as `tenant.github.io` and
 * `tenant.vercel.app` remain separate identities.
 */
export function registrableDomain(value: string | null | undefined): string {
  if (value == null || value.trim() === '') return ''
  return getDomain(value, DOMAIN_PARSE_OPTIONS)?.toLowerCase() ?? ''
}

/** Normalize a user-supplied project domain for matching and deduplication. */
export function normalizeProjectDomain(input: string): string {
  return hostOf(input) ?? input.trim().toLowerCase().replace(/^www\./, '')
}

/**
 * The stored form of a competitor domain: its registrable domain (eTLD+1), so
 * a subdomain label like `offers` in `offers.quotebird.test` never leaks into
 * brand-token matching, or the normalized host when there is no recognizable
 * suffix. Every competitor write and lookup (REST, apply, CLI, discovery
 * promote) uses this, and a lookup compares stored rows in this form too, so
 * a row stored unnormalized by an older build stays reachable.
 */
export function normalizeCompetitorDomain(input: string): string {
  return registrableDomain(input) || normalizeProjectDomain(input)
}

/** Platforms that give each customer a site under their own domain and are not on the Public Suffix List. */
const SHARED_PLATFORMS = [
  'atlassian.net', 'bandcamp.com', 'beehiiv.com', 'bigcartel.com', 'business.site', 'canva.site', 'clickfunnels.com',
  'edublogs.org', 'eklablog.com', 'etsy.com', 'freshdesk.com', 'ghost.io', 'glide.page', 'glideapp.io', 'godaddysites.com',
  'guestybookings.com', 'hashnode.dev', 'holidayfuture.com', 'homestead.com', 'hs-sites.com', 'itch.io', 'jimdofree.com',
  'jimdosite.com', 'kinsta.cloud', 'libsyn.com', 'livejournal.com', 'lodgify.com', 'medium.com', 'multiscreensite.com',
  'mybigcommerce.com', 'mykajabi.com', 'mystrikingly.com', 'negocio.site', 'over-blog.com', 'podbean.com', 'site123.me',
  'sites.google.com', 'softr.app', 'squarespace.com', 'strikingly.com', 'substack.com', 'super.site', 'teachable.com',
  'thinkific.com', 'tilda.ws', 'tumblr.com', 'typeform.com', 'typepad.com', 'ueniweb.com', 'unbouncepages.com',
  'vistaprintdigital.com', 'webnode.com', 'webnode.page', 'webs.com', 'weebly.com', 'weeblysite.com', 'wordpress.com',
  'wpcomstaging.com', 'wpengine.com', 'zendesk.com',
] as const

/** Whether a site is one customer's space on a platform many share: `name.github.io`, `name.wordpress.com`. */
export function isOnSharedPlatform(site: string): boolean {
  const host = hostOf(site)
  // The registered domain, reading no private suffix, so `name.github.io` gives `github.io`.
  const domain = host && getDomain(host)
  if (!domain) return false
  return normalizeCompetitorDomain(host) !== domain
    || (host !== domain && SHARED_PLATFORMS.some(platform => hostMatchesDomain(host, platform)))
}

/** The registrable domain without its public suffix. */
export function brandLabelFromDomain(value: string | null | undefined): string {
  if (value == null || value.trim() === '') return ''
  return getDomainWithoutSuffix(value, DOMAIN_PARSE_OPTIONS)?.toLowerCase() ?? ''
}

/**
 * The brand label a stored competitor domain contributes: its domain label, or
 * the domain itself when it has no recognizable suffix. A Simple run freezes
 * competitors with this label, and qualified-alias writes check against it.
 */
export function competitorLabelFromDomain(domain: string): string {
  return brandLabelFromDomain(domain) || domain
}

/** Whether a name only repeats the address, with or without its ending. Advanced setup fills one in for a website added without a name. */
export function repeatsAddress(domain: string, name: string): boolean {
  return [domain.replace(/^www\./, ''), normalizeCompetitorDomain(domain), brandLabelFromDomain(domain)].includes(name.trim())
}

/**
 * True when `candidate` is the same host as `domain`, or a subdomain of it.
 * Both inputs may be bare hosts or full URLs.
 */
export function hostMatchesDomain(
  candidate: string | null | undefined,
  domain: string | null | undefined,
): boolean {
  const candidateHost = hostOf(candidate)
  const domainHost = hostOf(domain)
  if (!candidateHost || !domainHost) return false
  return candidateHost === domainHost || candidateHost.endsWith(`.${domainHost}`)
}

/** Gemini's trusted redirect proxy is an exact host + route, never a suffix match. */
export function isVertexGroundingRedirect(url: URL): boolean {
  return url.protocol === 'https:'
    && url.hostname === VERTEX_AI_SEARCH_PROXY_DOMAIN
    && url.pathname.startsWith('/grounding-api-redirect/')
}

/** Accept a host/path or a full web URL, without URL's permissive scheme repair. */
function ownedUrl(input: string): URL | null {
  const value = input.trim().split(/[?#]/, 1)[0]!
  const bare = value.replace(/^https?:\/\//i, '')
  if (!bare || bare.startsWith('/') || /[\s\\]/.test(bare)) return null
  const authority = bare.split('/', 1)[0]!
  const defaultPort = /^http:\/\//i.test(value) ? ':80' : ':443'
  const host = authority.endsWith(defaultPort) ? authority.slice(0, -defaultPort.length) : authority
  if (!host || /[:@%]/.test(host)) return null
  return URL.parse(bare === value ? `https://${bare}` : value)
}

// Decode letters for case folding while preserving escaped delimiters such as %2F.
function ownedPath(url: URL): string {
  return url.pathname.replace(/(?:%[89a-f][a-f0-9])+|%[a-f0-9]{2}/gi, escape => {
    try {
      const decoded = decodeURIComponent(escape)
      return /^[\p{L}\p{N}\p{M}._~-]+$/u.test(decoded) ? decoded : escape
    } catch {
      return escape
    }
  })
}

/** Store a path on one public host. Preserve spelling for display, fold case for comparison. */
export function normalizeOwnedUrlPrefix(input: string): string | null {
  // Refuse dot segments instead of silently widening a configured path.
  if (/[?#*]/.test(input) || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(input.trim())) return null
  const url = ownedUrl(input)
  if (!url) return null
  const host = normalizeHostname(url.hostname.replace(/^www\./, ''))
  if (!host || host.startsWith('www.')) return null
  const { domain, isIcann } = parseDomain(host)
  const path = dropTrailingSlash(ownedPath(url))
  if (!isIcann || !domain || path.length < 2) return null
  return host + path
}

/** Match stored prefixes at a path boundary. Neither a host alone nor a redirect is page evidence. */
export function findOwnedUrlPrefix(input: string, prefixes: readonly string[]): string | undefined {
  if (!prefixes.length) return undefined
  const url = ownedUrl(input)
  if (!url || isVertexGroundingRedirect(url)) return undefined
  const key = url.hostname.replace(/^www\./, '') + ownedPath(url).toLowerCase()
  return prefixes.find(prefix => {
    const normalized = prefix.toLowerCase()
    return normalized.includes('/') && (key === normalized || key.startsWith(normalized + '/'))
  })
}

/** True when a host/URL belongs to any domain in `domains`. */
export function hostMatchesAnyDomain(
  candidate: string | null | undefined,
  domains: readonly string[],
): boolean {
  return domains.some(domain => hostMatchesDomain(candidate, domain))
}

/**
 * Extract normalized domain hosts from prose using `linkify-it` for text
 * recognition and `tldts` for hostname/PSL validation.
 */
export function extractDomainsFromText(text: string | null | undefined): string[] {
  if (!text) return []
  const domains = new Set<string>()
  for (const match of LINKIFY.match(text) ?? []) {
    if (match.schema === 'mailto:') continue
    const host = hostOf(match.url)
    if (!host || !registrableDomain(host)) continue
    domains.add(host)
  }
  return [...domains]
}

/** True when prose contains `domain` itself or one of its subdomains. */
export function textContainsDomain(
  text: string | null | undefined,
  domain: string | null | undefined,
): boolean {
  return extractDomainsFromText(text).some(candidate => hostMatchesDomain(candidate, domain))
}

/** Bump when path normalization changes require repairing previously stored GA paths. */
export const URL_PATH_NORMALIZATION_VERSION = 4

export function normalizeUrlPath(input: string | null | undefined): string | null {
  if (input == null) return null
  let trimmed = input.trim()
  if (trimmed === '') return null

  // In a query, &nbsp; may be an ampersand followed by a literal key.
  // Sorting that key after another must not turn it into a pasted space.
  const entity = trimmed.indexOf('&nbsp;')
  if (entity !== -1 && !/[?#]/.test(trimmed.slice(0, entity))) {
    trimmed = trimmed.slice(0, entity)
  }
  trimmed = trimmed
    .replace(/\s+/g, ' ')
    .trim()

  if (trimmed === '' || trimmed === '/') return '/'
  if (trimmed === '(not set)') return null

  // Special case for artifacts like "/) open" -> "/"
  if (trimmed.startsWith('/) ') || trimmed.startsWith('/ ')) {
    trimmed = '/'
  }
  if (trimmed.includes(' ')) {
    trimmed = trimmed.split(' ')[0]
  }
  if (trimmed === '' || trimmed === '/') return '/'

  let pathPart: string
  let queryPart: string

  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL
    try {
      url = new URL(trimmed)
    } catch {
      return null
    }
    pathPart = url.pathname || '/'
    queryPart = url.search.startsWith('?') ? url.search.slice(1) : url.search
  } else {
    let raw = trimmed
    const hashIdx = raw.indexOf('#')
    if (hashIdx !== -1) raw = raw.slice(0, hashIdx)
    const qIdx = raw.indexOf('?')
    if (qIdx === -1) {
      pathPart = raw
      queryPart = ''
    } else {
      pathPart = raw.slice(0, qIdx)
      queryPart = raw.slice(qIdx + 1)
    }
  }

  // Opaque query values never participate in slug cleanup.
  pathPart = collapseRootIndex(cleanLandingSlug(pathPart))

  const pairs = parseQuery(queryPart).filter(pair => keepQueryPair(pair, true))
  pairs.sort((a, b) => compareText(a.key, b.key))

  if (pairs.length === 0) return pathPart
  return `${pathPart}?${encodeQuery(pairs)}`
}


/** Normalize a landing-page prefix using the same URL identity as stored GA rows. */
export function normalizePathPrefix(value: string | undefined): string | null {
  if (!value) return null
  const normalized = normalizeUrlPath(value)
  if (!normalized) return null
  return normalized.startsWith('/') ? normalized : `/${normalized}`
}

export function isSitemapOwnedByProperty(sitemapUrl: string, propertyId: string, canonicalDomain: string): boolean {
  let sitemap: URL
  try {
    sitemap = new URL(sitemapUrl)
  } catch {
    return false
  }
  if (sitemap.protocol !== 'http:' && sitemap.protocol !== 'https:') return false

  if (/^sc-domain:/i.test(propertyId)) {
    const domain = normalizeHostname(propertyId.slice('sc-domain:'.length))
    return domain !== null && (sitemap.hostname === domain || sitemap.hostname.endsWith('.' + domain))
  }

  if (/^\d+$/.test(propertyId)) {
    const projectHost = hostOf(canonicalDomain)
    return !!projectHost && hostOf(sitemap.hostname) === projectHost
  }

  try {
    const property = new URL(propertyId)
    if (property.protocol !== 'http:' && property.protocol !== 'https:') return false
    if (sitemap.origin !== property.origin) return false
    const prefix = property.pathname.endsWith('/') ? property.pathname : `${property.pathname}/`
    return sitemap.pathname === property.pathname || sitemap.pathname.startsWith(prefix)
  } catch {
    return false
  }
}

export const searchSiteUrlSchema = z.httpUrl()

/** A URL-prefix site distinguishes its scheme, www host, port and path. Bare hosts default to HTTPS. */
export function searchSiteUrl(input: string): string | null {
  const value = input.trim()
  const result = searchSiteUrlSchema.safeParse(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`)
  if (!result.success) return null
  const url = new URL(result.data)
  return url.username || url.password || url.search || url.hash ? null : url.href
}

/** Discover a sitemap under the selected Google or Bing property. */
export function defaultSearchSitemapUrl(property: string, canonicalDomain: string): string | null {
  const domain = /^sc-domain:(.+)$/i.exec(property)?.[1]
  let site: string | null
  if (domain) {
    const project = searchSiteUrl(canonicalDomain)
    site = project && isSitemapOwnedByProperty(project, property, canonicalDomain) ? project : searchSiteUrl(domain)
  } else {
    // Historical numeric Google properties used the project's own site.
    site = searchSiteUrl(/^\d+$/.test(property) ? canonicalDomain : property)
  }
  return site ? new URL('sitemap.xml', site.endsWith('/') ? site : site + '/').href : null
}
