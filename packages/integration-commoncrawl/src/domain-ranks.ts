import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import { Readable, Transform, type Readable as ReadableStreamType } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { createGunzip } from 'node:zlib'
import { hostOf } from '@canonry/canonry-contracts'
import { isValidReleaseId } from './release-id.js'
import { reverseDomain } from './reverse-domain.js'

const CC_RANKS_BASE_URL = 'https://data.commoncrawl.org/projects/hyperlinkgraph'
const CC_RANKS_ALLOWED_HOST = 'data.commoncrawl.org'
const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_MAX_COMPRESSED_BYTES = 4 * 1024 * 1024 * 1024
const DEFAULT_MAX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024 * 1024
const DEFAULT_MAX_LINE_BYTES = 64 * 1024
const MAX_REDIRECTS = 3

export interface DomainRankRecord {
  domain: string
  releaseId: string
  rank: number | null
  harmonicCentrality: number | null
  pageRank: number | null
  sitesInRelease: number | null
}

export interface QueryDomainRanksOptions {
  /** Optional local path to an already-cached `<release>-domain-ranks.txt.gz`. */
  ranksPath?: string
  /** Optional known total ranked domains in the release; allows early exit once found. */
  sitesInRelease?: number
  /** Request timeout in milliseconds. Defaults to 60s. */
  timeoutMs?: number
  /** Maximum compressed input size in bytes. Defaults to 4 GiB. */
  maxCompressedBytes?: number
  /** Maximum gunzipped output size in bytes (gzip-bomb guard). Defaults to 20 GiB. */
  maxUncompressedBytes?: number
  /** Maximum single TSV line length in UTF-16 code units/bytes guard. Defaults to 64 KiB. */
  maxLineBytes?: number
  /** Optional caller abort signal. */
  signal?: AbortSignal
  /** Injectable fetch implementation for testing. */
  fetchImpl?: typeof fetch
}

interface ParsedHeader {
  hostRevIdx: number
  harmonicPosIdx: number
  harmonicValIdx: number | null
  pageRankValIdx: number | null
}

interface MatchedRank {
  rank: number | null
  harmonicCentrality: number | null
  pageRank: number | null
}

function assertAllowedRanksUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl)
  if (
    parsed.protocol !== 'https:'
    || parsed.hostname !== CC_RANKS_ALLOWED_HOST
    || parsed.port !== ''
    || parsed.username !== ''
    || parsed.password !== ''
  ) {
    throw new Error(`Disallowed Common Crawl domain-ranks URL origin: ${parsed.origin}`)
  }
  return parsed.toString()
}

export function domainRanksUrl(releaseId: string): string {
  if (!isValidReleaseId(releaseId)) {
    throw new Error(`Invalid Common Crawl release id: ${releaseId}`)
  }
  return assertAllowedRanksUrl(
    `${CC_RANKS_BASE_URL}/${releaseId}/domain/${releaseId}-domain-ranks.txt.gz`,
  )
}

async function fetchWithSameOriginRedirects(
  initialUrl: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<Response> {
  let currentUrl = assertAllowedRanksUrl(initialUrl)
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const res = await fetchImpl(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal,
    })
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {})
      const location = res.headers.get('location')
      if (!location) {
        throw new Error(`Redirect response ${res.status} missing Location header for ${currentUrl}`)
      }
      if (redirects === MAX_REDIRECTS) {
        throw new Error(`Too many redirects while fetching Common Crawl domain-ranks for ${initialUrl}`)
      }
      currentUrl = assertAllowedRanksUrl(new URL(location, currentUrl).toString())
      continue
    }
    if (res.url) {
      assertAllowedRanksUrl(res.url)
    }
    return res
  }
  throw new Error(`Too many redirects while fetching Common Crawl domain-ranks for ${initialUrl}`)
}

function parsePositiveSafeInteger(value: string | undefined): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function parseFiniteFloat(value: string | undefined): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

function parseContentLength(value: string | null): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
}

function parseHeader(line: string): ParsedHeader {
  const columns = line.split('\t').map(col => col.trim().replace(/^#/, '').toLowerCase())
  const indexOf = (name: string): number | null => {
    const idx = columns.indexOf(name)
    return idx >= 0 ? idx : null
  }
  const hostRevIdx = indexOf('host_rev')
  const harmonicPosIdx = indexOf('harmonicc_pos')
  if (hostRevIdx === null || harmonicPosIdx === null) {
    throw new Error('Common Crawl domain-ranks header is missing required columns (#host_rev, #harmonicc_pos)')
  }
  return {
    hostRevIdx,
    harmonicPosIdx,
    harmonicValIdx: indexOf('harmonicc_val'),
    pageRankValIdx: indexOf('pr_val'),
  }
}

function createAbortController(timeoutMs: number, callerSignal?: AbortSignal): {
  controller: AbortController
  cleanup: () => void
} {
  const controller = new AbortController()
  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason ?? new Error('domain-ranks request aborted'))
  }
  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort()
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    }
  }
  const timer = setTimeout(() => {
    controller.abort(new Error(`Common Crawl domain-ranks request timed out after ${timeoutMs}ms`))
  }, timeoutMs)
  timer.unref?.()
  return {
    controller,
    cleanup: () => {
      clearTimeout(timer)
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort)
      }
    },
  }
}

/**
 * Queries Common Crawl's `<release>-domain-ranks.txt.gz` for a single domain's
 * harmonic-centrality rank, harmonic centrality value, and PageRank value.
 *
 * Returns `null` when the release ranks file returns 404 or the domain is not
 * present in the file. Enforces origin allowlisting (HTTPS on
 * `data.commoncrawl.org` only), same-origin redirects, request timeout, and
 * compressed/uncompressed/line size bounds.
 */
export async function queryDomainRanks(
  domain: string,
  releaseId: string,
  opts: QueryDomainRanksOptions = {},
): Promise<DomainRankRecord | null> {
  if (!isValidReleaseId(releaseId)) {
    throw new Error(`Invalid Common Crawl release id: ${releaseId}`)
  }

  const normalizedDomain = hostOf(domain)
  if (!normalizedDomain) return null
  const targetRev = reverseDomain(normalizedDomain)

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxCompressedBytes = opts.maxCompressedBytes ?? DEFAULT_MAX_COMPRESSED_BYTES
  const maxUncompressedBytes = opts.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES
  const maxLineBytes = opts.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES
  const knownSites = opts.sitesInRelease !== undefined && Number.isSafeInteger(opts.sitesInRelease) && opts.sitesInRelease > 0
    ? opts.sitesInRelease
    : null

  const { controller, cleanup } = createAbortController(timeoutMs, opts.signal)
  let sourceStream: ReadableStreamType | null = null
  let compressedGuard: Transform | null = null
  let gunzip: ReturnType<typeof createGunzip> | null = null
  const onAbort = () => {
    const reason = controller.signal.reason instanceof Error
      ? controller.signal.reason
      : new Error('Common Crawl domain-ranks request aborted')
    sourceStream?.destroy(reason)
    compressedGuard?.destroy(reason)
    gunzip?.destroy(reason)
  }
  controller.signal.addEventListener('abort', onAbort, { once: true })

  try {
    if (opts.ranksPath) {
      const stat = await fs.stat(opts.ranksPath)
      if (!stat.isFile()) {
        throw new Error(`Common Crawl domain-ranks path is not a regular file: ${opts.ranksPath}`)
      }
      if (stat.size > maxCompressedBytes) {
        throw new Error(`Common Crawl domain-ranks file exceeds maxCompressedBytes (${stat.size} > ${maxCompressedBytes})`)
      }
      sourceStream = createReadStream(opts.ranksPath)
    } else {
      const fetchImpl = opts.fetchImpl ?? fetch
      const url = domainRanksUrl(releaseId)
      const res = await fetchWithSameOriginRedirects(url, fetchImpl, controller.signal)
      if (res.status === 404) {
        await res.body?.cancel().catch(() => {})
        return null
      }
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {})
        throw new Error(`HTTP ${res.status} ${res.statusText} for Common Crawl domain-ranks (${releaseId})`)
      }
      const contentLength = parseContentLength(res.headers.get('content-length'))
      if (contentLength !== null && contentLength > maxCompressedBytes) {
        await res.body.cancel().catch(() => {})
        throw new Error(`Common Crawl domain-ranks content-length exceeds maxCompressedBytes (${contentLength} > ${maxCompressedBytes})`)
      }
      sourceStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>)
    }

    let compressedBytes = 0
    compressedGuard = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        compressedBytes += chunk.length
        if (compressedBytes > maxCompressedBytes) {
          cb(new Error(`Common Crawl domain-ranks exceeded maxCompressedBytes (${maxCompressedBytes})`))
          return
        }
        cb(null, chunk)
      },
    })

    gunzip = createGunzip()
    sourceStream.on('error', (err) => {
      compressedGuard?.destroy(err)
      gunzip?.destroy(err)
    })
    compressedGuard.on('error', (err) => {
      gunzip?.destroy(err)
    })
    sourceStream.pipe(compressedGuard).pipe(gunzip)

    const decoder = new StringDecoder('utf8')
    let uncompressedBytes = 0
    let remainder = ''
    const state: {
      header: ParsedHeader | null
      matched: MatchedRank | null
      maxPos: number
    } = {
      header: null,
      matched: null,
      maxPos: 0,
    }

    const processLine = (rawLine: string): boolean => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
      if (!line) return false
      if (!state.header) {
        state.header = parseHeader(line)
        return false
      }
      const cols = line.split('\t')
      const pos = parsePositiveSafeInteger(cols[state.header.harmonicPosIdx])
      if (pos !== null && pos > state.maxPos) {
        state.maxPos = pos
      }
      const rev = cols[state.header.hostRevIdx]?.trim().toLowerCase()
      if (rev === targetRev) {
        state.matched = {
          rank: pos,
          harmonicCentrality: state.header.harmonicValIdx !== null ? parseFiniteFloat(cols[state.header.harmonicValIdx]) : null,
          pageRank: state.header.pageRankValIdx !== null ? parseFiniteFloat(cols[state.header.pageRankValIdx]) : null,
        }
        return knownSites !== null
      }
      return false
    }

    let stoppedEarly = false
    for await (const chunk of gunzip) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      uncompressedBytes += buf.length
      if (uncompressedBytes > maxUncompressedBytes) {
        throw new Error(`Common Crawl domain-ranks exceeded maxUncompressedBytes (${maxUncompressedBytes})`)
      }
      const text = remainder + decoder.write(buf)
      let start = 0
      let newlineIdx = text.indexOf('\n', start)
      while (newlineIdx !== -1) {
        const line = text.slice(start, newlineIdx)
        if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
          throw new Error(`Common Crawl domain-ranks line exceeded maxLineBytes (${maxLineBytes})`)
        }
        if (processLine(line)) {
          stoppedEarly = true
          break
        }
        start = newlineIdx + 1
        newlineIdx = text.indexOf('\n', start)
      }
      if (stoppedEarly) {
        remainder = ''
        break
      }
      remainder = text.slice(start)
      if (Buffer.byteLength(remainder, 'utf8') > maxLineBytes) {
        throw new Error(`Common Crawl domain-ranks line exceeded maxLineBytes (${maxLineBytes})`)
      }
    }

    if (!stoppedEarly) {
      const tail = remainder + decoder.end()
      if (tail) {
        if (Buffer.byteLength(tail, 'utf8') > maxLineBytes) {
          throw new Error(`Common Crawl domain-ranks line exceeded maxLineBytes (${maxLineBytes})`)
        }
        processLine(tail)
      }
    }

    if (!state.header) {
      throw new Error(`Common Crawl domain-ranks file for ${releaseId} is empty or missing header`)
    }
    if (!state.matched) {
      return null
    }
    return {
      domain: normalizedDomain,
      releaseId,
      rank: state.matched.rank,
      harmonicCentrality: state.matched.harmonicCentrality,
      pageRank: state.matched.pageRank,
      sitesInRelease: knownSites ?? (state.maxPos > 0 ? state.maxPos : null),
    }
  } finally {
    controller.signal.removeEventListener('abort', onAbort)
    cleanup()
    gunzip?.destroy()
    compressedGuard?.destroy()
    sourceStream?.destroy()
  }
}
