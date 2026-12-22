import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { createGuardedFetch, EgressFailedError, EgressRefusedError } from '@canonry/canonry-api-routes'
import { createLogger } from './logger.js'
import { classifyOutcomeError, describeError, OutcomeReasonCodes } from '@canonry/canonry-contracts'
import { withOutcomeReason } from './sync-outcome.js'
import { isLoopbackBindHost } from './serve-endpoint.js'

const log = createLogger('SitemapParser')

const gunzipAsync = promisify(zlib.gunzip)
const SITEMAP_FETCH_TIMEOUT_MS = 15_000
const MAX_SITEMAP_BYTES = 10 * 1024 * 1024
const MAX_SITEMAPS = 100

const LOC_REGEX = /<loc>([^<]+)<\/loc>/gi
const SITEMAP_TAG_REGEX = /<sitemap>[\s\S]*?<\/sitemap>/gi

// An override, saved sitemap or index entry is untrusted. Only an explicitly
// selected local site can authorize loopback, on its exact origin at every hop.
const publicFetch = createGuardedFetch()
const localFetch = createGuardedFetch({ allowLoopback: true })

async function fetchSitemap(url: string, localOrigin: string | undefined): Promise<Response> {
  try {
    const init = { signal: AbortSignal.timeout(SITEMAP_FETCH_TIMEOUT_MS) }
    if (!localOrigin) return await publicFetch(url, init)
    return await localFetch(url, init, {
      allowTarget: target => target.origin === localOrigin,
      onRedirect: ({ to }) => {
        if (to.origin !== localOrigin) throw new EgressRefusedError(`Refused to connect to ${to.host}: outside the selected local site`, true)
      },
    })
  } catch (err) {
    // The refusal names the hop it refused, which a redirect makes different
    // from the sitemap that was asked for, so the message names both.
    if (err instanceof EgressRefusedError) {
      throw withOutcomeReason(new Error(`Sitemap ${url} rejected: ${err.message}`), OutcomeReasonCodes.BLOCKED_UNSAFE_URL)
    }
    if (err instanceof EgressFailedError) {
      throw withOutcomeReason(new Error(`Failed to fetch sitemap at ${url}: ${err.message}`), OutcomeReasonCodes.NETWORK)
    }
    throw err
  }
}

async function readResponseBytesWithLimit(res: Response, maxBytes: number): Promise<Buffer> {
  const contentLength = res.headers.get('content-length')
  if (contentLength !== null) {
    const declared = Number.parseInt(contentLength, 10)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel()
      throw new Error(`Sitemap exceeds maximum size limit of ${maxBytes} bytes`)
    }
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.byteLength > maxBytes) {
      throw new Error(`Sitemap exceeds maximum size limit of ${maxBytes} bytes`)
    }
    return buf
  }
  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error(`Sitemap exceeds maximum size limit of ${maxBytes} bytes`)
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

// Read a sitemap response body, transparently decompressing if the payload is
// gzipped. Detects gzip via the magic header bytes (0x1f 0x8b) rather than
// trusting the URL extension or Content-Encoding header — Node's fetch already
// auto-decompresses transport-level gzip, but static `.xml.gz` files served
// without `Content-Encoding: gzip` reach us as raw deflate bytes. Both the raw
// transfer and decompressed payload are capped at MAX_SITEMAP_BYTES to prevent
// gzip-bomb memory exhaustion.
async function readSitemapBody(res: Response): Promise<string> {
  const bytes = await readResponseBytesWithLimit(res, MAX_SITEMAP_BYTES)
  const isGzipped = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
  if (!isGzipped) {
    return bytes.toString('utf8')
  }
  const decompressed = await gunzipAsync(bytes, { maxOutputLength: MAX_SITEMAP_BYTES })
  return decompressed.toString('utf8')
}

export interface FetchSitemapOptions {
  /**
   * Runs before each sitemap file is fetched, a child of an index included. A
   * job passes its run check: a throw ends the walk with that error, where a
   * failing child would only be skipped.
   */
  beforeRequest?: () => void
}

export async function fetchAndParseSitemap(sitemapUrl: string, connectedSite?: string, options: FetchSitemapOptions = {}): Promise<string[]> {
  const site = connectedSite && URL.parse(connectedSite)
  const localOrigin = site && site.hostname && isLoopbackBindHost(site.hostname) && URL.parse(sitemapUrl)?.origin === site.origin
    ? site.origin : undefined
  const urls = new Set<string>()
  const visited = new Set<string>()
  await parseSitemapRecursive(sitemapUrl, urls, visited, 0, localOrigin, options.beforeRequest)
  return [...urls]
}

async function parseSitemapRecursive(
  url: string,
  urls: Set<string>,
  visited: Set<string>,
  depth: number,
  localOrigin: string | undefined,
  beforeRequest: (() => void) | undefined,
): Promise<void> {
  const isChild = depth > 0
  if (depth > 3) return // Prevent infinite recursion
  if (visited.has(url)) return // Skip sitemaps we've already fetched in this run
  if (visited.size >= MAX_SITEMAPS) return // Bound total fetched sitemaps per index
  visited.add(url)
  // Outside the try below, so a refusal stops the walk rather than being
  // skipped like a failing child.
  beforeRequest?.()

  let res: Response
  try {
    // The SSRF guard runs inside the try so a blocked nested-index child is
    // treated like any other failing child (skipped + warned) while a blocked
    // top-level URL still bubbles up and fails the run.
    res = await fetchSitemap(url, localOrigin)
  } catch (err) {
    // Top-level failures bubble up so the caller's run is marked failed; child
    // failures only warn so one bad nested sitemap doesn't doom the whole index.
    if (!isChild) throw err
    log.warn('child-sitemap.fetch-failed', {
      url,
      error: describeError(err),
    })
    return
  }

  if (!res.ok) {
    if (!isChild) {
      throw withOutcomeReason(
        new Error(`Failed to fetch sitemap at ${url}: ${res.status} ${res.statusText}`),
        classifyOutcomeError({ status: res.status }).reasonCode,
      )
    }
    log.warn('child-sitemap.http-error', { url, status: res.status, statusText: res.statusText })
    return
  }

  let xml: string
  try {
    xml = await readSitemapBody(res)
  } catch (err) {
    if (!isChild) throw err
    log.warn('child-sitemap.parse-failed', {
      url,
      error: describeError(err),
    })
    return
  }

  // Check if this is a sitemap index (contains <sitemap> tags)
  const sitemapEntries = xml.match(SITEMAP_TAG_REGEX)
  if (sitemapEntries) {
    for (const entry of sitemapEntries) {
      const locMatch = LOC_REGEX.exec(entry)
      LOC_REGEX.lastIndex = 0
      const inner = locMatch?.[1]?.trim()
      if (inner) {
        await parseSitemapRecursive(inner, urls, visited, depth + 1, localOrigin, beforeRequest)
      }
    }
    return
  }

  // Regular sitemap — extract all <loc> URLs
  let match: RegExpExecArray | null
  while ((match = LOC_REGEX.exec(xml)) !== null) {
    const inner = match[1]?.trim()
    if (inner) {
      urls.add(inner)
    }
  }
  LOC_REGEX.lastIndex = 0
}
