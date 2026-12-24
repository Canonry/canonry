import { EgressRefusedError } from '@canonry/canonry-api-routes'
import {
  describeError,
  hasMetaNoindex,
  hasXRobotsNoindex,
  isDisallowedByRobots,
  isRetryableHttpError,
  isRetryableProviderError,
  localBlockState,
  parseRobotsTxt,
  retryAfterDelayMs,
  strongestLocalBlock,
  withRetry,
  type LocalBlockCheck,
  type RobotsGroup,
  type SearchCrawler,
} from '@canonry/canonry-contracts'
import { createLogger } from './logger.js'
import { fetchSiteUrl, localSiteOrigin } from './sitemap-fetch.js'
import { SyncRunStopped } from './sync-claim.js'

const log = createLogger('Discoverability')

const MAX_RETRIES = 2
const FETCH_TIMEOUT_MS = 15_000
const CONCURRENCY = 4
/** How often a waiting pass looks for a cancelled run or a spent budget. */
const STOP_CHECK_MS = 1_000
/** Pages in a row the site could not serve before the pass stops asking it. */
const MAX_CONSECUTIVE_OUTAGES = 5
/** The pass runs before the run finishes, so a slow site leaves its remaining pages unchecked instead of holding the run. */
const PASS_BUDGET_MS = 10 * 60_000
const MAX_PAGE_BYTES = 2 * 1024 * 1024
/** RFC 9309 asks a crawler to read at least 500 KiB of robots.txt. */
const MAX_ROBOTS_BYTES = 500 * 1024

interface SiteBlockPass {
  urls: readonly string[]
  crawler: SearchCrawler
  /** The connected Search Console or Bing site; a local one admits its own loopback origin. */
  connectedSite: string
  /** Runs before every request. A throw, such as a cancelled run, ends the pass with that error. */
  assertRunning: () => void
  /** Stores one URL's result. A URL the pass never reached is not reported, so its row stays unchecked. */
  save: (url: string, check: LocalBlockCheck) => void
  /** Test seams: the guarded fetch the retry policy wraps, its sleep and the clock. */
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

class SiteHttpError extends Error {
  // The address stays out of the message, which the retry policy searches for words like "throttle".
  constructor(readonly status: number, readonly headers: Headers) {
    super(`HTTP ${status}`)
  }
}

interface RobotsFile {
  groups: RobotsGroup[]
  /** False when the file was longer than this reads, so a missing rule proves nothing. */
  whole: boolean
}

/** Reads at most `maxBytes` of the body. */
async function readCapped(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: '', truncated: false }
  const decoder = new TextDecoder()
  let text = ''
  let total = 0
  // Leaving the loop early cancels the stream.
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    text += decoder.decode(chunk.subarray(0, maxBytes - total), { stream: true })
    total += chunk.byteLength
    if (total > maxBytes) return { text, truncated: true }
  }
  return { text, truncated: false }
}

/**
 * Read whether the site itself blocks each URL from search (issue #357): its
 * robots.txt, meta robots tag and X-Robots-Tag header. Both sitemap sweeps run
 * this after the provider's verdicts are stored. It never fails the sweep: a
 * signal that cannot be read is null, never "not blocked".
 */
export async function checkSiteBlocks(pass: SiteBlockPass): Promise<{ checked: number; blocked: number; unknown: number }> {
  const now = pass.now ?? Date.now
  const deadline = now() + PASS_BUDGET_MS
  const robotsByOrigin = new Map<string, Promise<RobotsFile | null>>()
  const stop = new AbortController()
  const counts = { checked: 0, blocked: 0, unknown: 0 }
  let outages = 0
  let next = 0

  async function request(url: string): Promise<Response> {
    const res = await withRetry(async () => {
      pass.assertRunning()
      const init = { signal: AbortSignal.any([stop.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]) }
      const response = await (pass.fetchImpl?.(url, init) ?? fetchSiteUrl(url, localSiteOrigin(pass.connectedSite, url), init))
      if (response.ok) return response
      await response.body?.cancel().catch(() => {})
      throw new SiteHttpError(response.status, response.headers)
    }, {
      maxRetries: MAX_RETRIES,
      signal: stop.signal,
      isRetryable: (err) => !(err instanceof SyncRunStopped || err instanceof EgressRefusedError) && isRetryableProviderError(err),
      computeDelayMs: (_attempt, err, defaultMs) => retryAfterDelayMs(err) ?? defaultMs,
      ...(pass.sleep ? { sleep: pass.sleep } : {}),
    })
    outages = 0
    return res
  }

  /** A failed read is unknown. Only one the site could not serve counts as an outage; a 404 is an answer. */
  function failed(url: string, err: unknown): null {
    if (err instanceof SyncRunStopped) throw err
    if (stop.signal.reason instanceof SyncRunStopped) throw stop.signal.reason
    if (!(err instanceof EgressRefusedError) && isRetryableHttpError(err)) outages += 1
    else outages = 0
    log.warn('read-failed', { url, error: describeError(err) })
    return null
  }

  async function readRobots(origin: string): Promise<RobotsFile | null> {
    const url = `${origin}/robots.txt`
    try {
      const { text, truncated } = await readCapped(await request(url), MAX_ROBOTS_BYTES)
      // A rule cut in half would block more than the site asked for.
      return { groups: parseRobotsTxt(truncated ? text.slice(0, text.lastIndexOf('\n') + 1) : text), whole: !truncated }
    } catch (err) {
      // No file means no rules. A refusal does not: the site may answer a search crawler.
      if (err instanceof SiteHttpError && (err.status === 404 || err.status === 410)) return { groups: [], whole: true }
      return failed(url, err)
    }
  }

  async function robotsDisallow(url: string): Promise<boolean | null> {
    const { origin } = new URL(url)
    let robots = robotsByOrigin.get(origin)
    if (!robots) {
      robots = readRobots(origin)
      robotsByOrigin.set(origin, robots)
    }
    const file = await robots
    if (file === null) return null
    return isDisallowedByRobots(file.groups, url, pass.crawler) || (file.whole ? false : null)
  }

  async function check(url: string): Promise<LocalBlockCheck> {
    if (!URL.canParse(url)) return { localBlocked: null, localBlockReason: null }
    let robots: boolean | null = null
    let meta: boolean | null = null
    let header: boolean | null = null
    try {
      robots = await robotsDisallow(url)
      // The strongest signal is already proven, and the site asks crawlers not to read the page.
      if (robots !== true) {
        const res = await request(url)
        header = hasXRobotsNoindex(res.headers.get('x-robots-tag'), pass.crawler)
        const type = res.headers.get('content-type')
        if (type !== null && !/html/iu.test(type)) {
          await res.body?.cancel().catch(() => {})
          meta = false
        } else {
          const { text, truncated } = await readCapped(res, MAX_PAGE_BYTES)
          // NUL bytes mean an encoding this did not read, such as UTF-16.
          meta = hasMetaNoindex(text, pass.crawler) || (truncated || text.includes('\0') ? null : false)
        }
        // A crawler that follows a redirect needs leave to read where it lands.
        if (robots === false && res.url && res.url !== url) robots = await robotsDisallow(res.url)
      }
    } catch (err) {
      failed(url, err)
    }
    return {
      localBlocked: localBlockState(robots, meta, header),
      localBlockReason: strongestLocalBlock(robots, meta, header),
    }
  }

  async function worker(): Promise<void> {
    while (next < pass.urls.length && outages < MAX_CONSECUTIVE_OUTAGES && now() < deadline) {
      const url = pass.urls[next++]!
      const result = await check(url)
      try {
        pass.save(url, result)
      } catch (err) {
        if (err instanceof SyncRunStopped) throw err
        log.warn('save-failed', { url, error: describeError(err) })
      }
      counts.checked += 1
      if (result.localBlocked) counts.blocked += 1
      else if (result.localBlocked === null) counts.unknown += 1
    }
  }

  // Ends a wait or a request already under way, which the checks before each request cannot.
  const timer = setInterval(() => {
    try {
      pass.assertRunning()
      if (now() >= deadline) stop.abort(new Error('Site check ran out of time'))
    } catch (err) {
      stop.abort(err)
    }
  }, STOP_CHECK_MS)
  try {
    await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  } finally {
    clearInterval(timer)
  }
  return counts
}
