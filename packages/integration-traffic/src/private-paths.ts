import type { NormalizedTrafficRequest } from '@canonry/canonry-contracts'
import { AD_CLICK_ID_PARAMETERS, SOCIAL_NETWORK_CLICK_ID_PLATFORMS } from '@canonry/canonry-contracts'
import { isScannerPath } from './agent-trust.js'
import { browserAgentRequestKind, BrowserAgentRequestKinds, DOCUMENT_FILE, RESOURCE_QUERY_PARAMETERS, WOOCOMMERCE_BACKGROUND_CALLS } from './browser-agents.js'
import { ASSET_EXTENSION_PATTERN, KEPT_QUERY_PARAMETERS } from './journey.js'

// Framework data calls. With static files and documents, the only file
// endings kept: they decide whether a request counts as a page.
const DATA_FILE = /\.(?:json|rsc|data)$/
const FILE_ENDINGS = [ASSET_EXTENSION_PATTERN, DATA_FILE, DOCUMENT_FILE]
// Next.js names the page behind a data call: `/_next/data/<build>/checkout/X.json`.
const NEXT_DATA_FOLDER = /\/_next\/data\/[^/]+(?=\/)/
// What a longer name goes on with (`/checkout-tips`, `/services`). Anything
// else after a prefix, an escape or a stray `;` included, is below it.
const NAME_CHARACTER = /^[\p{L}\p{M}\p{N}_-]/u
const MAX_DECODES = 8
const CLICK_ID_PARAMETERS: ReadonlySet<string> = new Set([...AD_CLICK_ID_PARAMETERS, ...SOCIAL_NETWORK_CLICK_ID_PLATFORMS.keys()])
/** Stands in for a probe's own path, so a scanner still reads as one. */
const PROBE_MARKER = '/.probe'
/** Stands in for a folder a page fetches from or reports to by itself. */
const RESOURCE_MARKER = '/cdn-cgi'

function decodeEscapes(path: string): string {
  let current = path
  for (let i = 0; i < MAX_DECODES; i++) {
    const decoded = current.replace(/(?:%[0-9a-f]{2})+/gi, run => {
      try {
        return decodeURIComponent(run)
      } catch {
        return run
      }
    })
    if (decoded === current) break
    current = decoded
  }
  return current
}

/**
 * The spellings a path is compared in: unescaped, slashes and dot segments
 * resolved, lower case. The page it names comes first. Each page it steps back
 * out of follows (`/checkout/X/../../about` was in `/checkout`).
 */
function comparablePaths(path: string): [string, ...string[]] {
  const pathname = path.replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '').split(/[?#]/)[0] ?? ''
  const segments: string[] = []
  const left: string[] = []
  const current = () => `/${segments.join('/')}`.toLowerCase()
  let climbing = false
  for (const segment of decodeEscapes(pathname).normalize('NFC').split(/[\\/]+/)) {
    if (segment === '..') {
      if (!climbing) left.push(current())
      climbing = true
      segments.pop()
    } else if (segment && segment !== '.') {
      climbing = false
      segments.push(segment)
    }
  }
  return [current(), ...left]
}

/**
 * The stored form of a path under one of `prefixes`, or null when it is under
 * none. The longest prefix wins, so `/api/checkout/finalize` can stay its own
 * step while the rest of `/api` is hidden. The prefix page itself keeps its
 * path; anything below it becomes `<prefix>/*`. Nothing the visitor's address
 * held is copied except a known file ending, so a file is still not a page.
 */
export function privateTrafficPath(path: string, prefixes: readonly string[]): string | null {
  const [key, ...left] = comparablePaths(path)
  const keys = [key, ...left].flatMap(k => [k, k.replace(NEXT_DATA_FOLDER, '')])
  const prefix = prefixes
    .filter(candidate => {
      const [base] = comparablePaths(candidate)
      return keys.some(k => k.startsWith(base) && !NAME_CHARACTER.test(k.slice(base.length)))
    })
    .sort((a, b) => b.length - a.length)[0]
  if (prefix === undefined) return null
  if (key === comparablePaths(prefix)[0]) return prefix
  const ending = FILE_ENDINGS.map(pattern => pattern.exec(key)?.[0]).find(Boolean) ?? ''
  return `${prefix}/*${ending}`
}

/**
 * The query without what the site put in it: `utm_*` and the click ids ad and
 * social networks add (read to classify the visit, never stored), and the
 * names, not the values, of the parameters only a page's own fetches carry.
 */
function keptQuery(query: string | null): string | null {
  if (!query) return null
  const params = new URLSearchParams(query)
  const kept = new URLSearchParams()
  for (const name of KEPT_QUERY_PARAMETERS) {
    const value = params.get(name)
    if (value) kept.set(name, value)
  }
  for (const [name, value] of params) {
    const lower = name.toLowerCase()
    if (CLICK_ID_PARAMETERS.has(lower) && value.trim()) {
      kept.append(lower, value)
    } else if (RESOURCE_QUERY_PARAMETERS.includes(name)) {
      kept.set(name, name === 'wc-ajax' && WOOCOMMERCE_BACKGROUND_CALLS.has(value) ? value : '1')
    }
  }
  return kept.toString() || null
}

const withQuery = (address: string, query: string | null) => query ? `${address}?${query}` : address

/**
 * A referer names the page before, which can be a private one too. Every host
 * is read the same way: a site has more names than one request shows.
 */
function maskReferer(referer: string | null, prefixes: readonly string[]): string | null {
  if (!referer) return referer
  let url: URL
  try {
    url = new URL(referer)
  } catch {
    return referer
  }
  const path = privateTrafficPath(referer, prefixes)
  return path === null ? referer : withQuery(`${url.protocol}//${url.host}${path}`, keptQuery(url.search))
}

function siteOrigin(event: NormalizedTrafficRequest): string | null {
  if (event.host) return `https://${event.host}`
  try {
    const { protocol, host } = new URL(event.requestUrl ?? '')
    return `${protocol}//${host}`
  } catch {
    return null
  }
}

/**
 * Requests with everything below a private prefix taken out, before anything
 * is classified, counted or stored: booking references, reservation tokens
 * and account ids that sit in a path are too short or too readable for the
 * token rules in `maskJourneyPath`. The request itself stays, and counts as
 * what it was: a visit still shows that checkout was reached, a probe stays a
 * probe and a page's own fetch does not become a page load.
 */
export function maskPrivateTrafficPaths(
  events: readonly NormalizedTrafficRequest[],
  prefixes: readonly string[],
): NormalizedTrafficRequest[] {
  if (prefixes.length === 0) return [...events]
  return events.map(event => {
    const referer = maskReferer(event.referer, prefixes)
    let path = privateTrafficPath(event.path, prefixes)
    if (path === null) return referer === event.referer ? event : { ...event, referer }
    if (isScannerPath(event.path, { browser: true }) && !isScannerPath(path, { browser: true })) path += PROBE_MARKER
    const queryString = keptQuery(event.queryString)
    if (browserAgentRequestKind(event) === BrowserAgentRequestKinds.resource
      && browserAgentRequestKind({ ...event, path, queryString }) !== BrowserAgentRequestKinds.resource) path += RESOURCE_MARKER
    const origin = siteOrigin(event)
    return { ...event, path, queryString, requestUrl: event.requestUrl && origin ? withQuery(`${origin}${path}`, queryString) : null, referer }
  })
}
