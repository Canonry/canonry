import type { NormalizedTrafficRequest } from '@canonry/canonry-contracts'
import { KEPT_QUERY_PARAMETERS, ASSET_EXTENSION_PATTERN } from './journey.js'
import { trafficPagePath } from './rollup.js'

const KEPT_EXTENSION_PATTERN = /\.json$/i

/** The spelling two paths are compared in: parsed, escaped slashes as slashes, lower case. */
function comparablePath(path: string): string {
  return (trafficPagePath(path) ?? path).replace(/%2f/gi, '/').toLowerCase()
}

/**
 * The stored form of a path under one of `prefixes`, or null when it is under
 * none. The longest prefix wins, so `/api/checkout/finalize` can stay its own
 * step while the rest of `/api` is hidden. The prefix page itself keeps its
 * path; anything below it becomes `<prefix>/*`. The extension of a static file
 * or JSON call stays, so it is still not read as a page.
 */
export function privateTrafficPath(path: string, prefixes: readonly string[]): string | null {
  const key = comparablePath(path.split(/[?#]/)[0] || '/')
  const prefix = prefixes
    .filter(candidate => {
      const base = comparablePath(candidate)
      return key === base || key.startsWith(`${base}/`) || key.startsWith(`${base}.`)
    })
    .sort((a, b) => b.length - a.length)[0]
  if (prefix === undefined) return null
  if (key === comparablePath(prefix)) return prefix
  const extension = ASSET_EXTENSION_PATTERN.exec(key)?.[0] ?? KEPT_EXTENSION_PATTERN.exec(key)?.[0] ?? ''
  return `${prefix}/*${extension}`
}

function keptQuery(query: string | null): string | null {
  if (!query) return null
  const params = new URLSearchParams(query)
  const kept = new URLSearchParams()
  for (const name of KEPT_QUERY_PARAMETERS) {
    const value = params.get(name)
    if (value) kept.set(name, value)
  }
  return kept.toString() || null
}

const bareHost = (host: string) => host.toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '')

/** A same-site referer names the page before, which can be a private one too. */
function maskReferer(referer: string | null, host: string | null, prefixes: readonly string[]): string | null {
  if (!referer || !host) return referer
  let url: URL
  try {
    url = new URL(referer)
  } catch {
    return referer
  }
  if (bareHost(url.host) !== bareHost(host)) return referer
  const path = privateTrafficPath(url.pathname, prefixes)
  if (path === null) return referer
  const query = keptQuery(url.search)
  return `${url.origin}${path}${query ? `?${query}` : ''}`
}

/**
 * Requests with everything below a private prefix taken out, before anything
 * is classified, counted or stored: booking references, reservation tokens
 * and account ids that sit in a path are too short or too readable for the
 * token rules in `maskJourneyPath`. The request itself stays, so a visit still
 * shows that checkout was reached. Of the query only `utm_*` is kept.
 */
export function maskPrivateTrafficPaths(
  events: readonly NormalizedTrafficRequest[],
  prefixes: readonly string[],
): NormalizedTrafficRequest[] {
  if (prefixes.length === 0) return [...events]
  return events.map(event => {
    const referer = maskReferer(event.referer, event.host, prefixes)
    const path = privateTrafficPath(event.path, prefixes)
    if (path === null) return referer === event.referer ? event : { ...event, referer }
    const queryString = keptQuery(event.queryString)
    return {
      ...event,
      path,
      queryString,
      requestUrl: event.requestUrl && event.host ? `https://${event.host}${path}${queryString ? `?${queryString}` : ''}` : null,
      referer,
    }
  })
}
