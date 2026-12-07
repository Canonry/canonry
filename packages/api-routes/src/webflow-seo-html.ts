import { createHash } from 'node:crypto'
import { retryAfterDelayMs, type WebflowPublicHtmlDto, type WebflowPublicHtmlTransport } from '@canonry/canonry-contracts'
import { createGuardedFetch, EgressRefusedError } from './guarded-fetch.js'
import { emptyWebflowHtmlSections, extractWebflowHtml } from './webflow-seo-extract.js'
import { webflowPublicHtmlFindings } from './webflow-seo-findings.js'

const publicFetch = createGuardedFetch()
const maxHtmlBytes = 1024 * 1024
const maxPublicReads = 4
const timeoutMs = 8000
let activeReads = 0

const signedQueryKey = /^(?:x-amz-.+|x-goog-.+|access[_-]?token|token|password|signature|credential|secret|sig)$/iu

export interface WebflowPublicHtmlRequest {
  url: string
  /** Only this connected site's explicitly verified or selected inventory hosts. */
  allowedHosts: readonly string[]
  signal?: AbortSignal
}

function cleanUrl(url: URL): string {
  const clean = new URL(url)
  clean.username = ''
  clean.password = ''
  clean.hash = ''
  const sensitiveKeys = [...clean.searchParams.keys()].filter(key => signedQueryKey.test(key))
  for (const key of sensitiveKeys) clean.searchParams.delete(key)
  return clean.href
}

async function readBoundedBody(response: Response): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = response.body?.getReader()
  if (!reader) return { bytes: new Uint8Array(), truncated: false }
  const chunks: Uint8Array[] = []
  let length = 0
  let truncated = false
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      const available = maxHtmlBytes - length
      chunks.push(chunk.value.subarray(0, available))
      length += Math.min(available, chunk.value.byteLength)
      if (chunk.value.byteLength > available) {
        truncated = true
        break
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return { bytes: Buffer.concat(chunks, length), truncated }
}

function renderEvidence(transport: WebflowPublicHtmlTransport, sections = emptyWebflowHtmlSections()): WebflowPublicHtmlDto {
  return { transport, ...sections, findings: webflowPublicHtmlFindings({ transport, ...sections }) }
}

function htmlText(bytes: Uint8Array, contentType: string): string {
  const charset = /;\s*charset\s*=\s*["']?([^;"'\s]+)/iu.exec(contentType)?.[1]
  let decoder: TextDecoder
  try {
    decoder = new TextDecoder(charset ?? 'utf-8')
  } catch {
    decoder = new TextDecoder()
  }
  return decoder.decode(bytes)
}

/** Fetch one authorized public page, preserving only server HTML evidence. */
export async function readWebflowPublicHtml(input: WebflowPublicHtmlRequest): Promise<WebflowPublicHtmlDto> {
  const observedAt = new Date().toISOString()
  const requested = URL.parse(input.url)
  const transport: WebflowPublicHtmlTransport = {
    source: 'server-html', state: 'unavailable', coverage: 'unavailable', observedAt,
    requestedUrl: requested ? cleanUrl(requested) : '', finalUrl: null,
    status: null, contentType: null, contentHash: null, redirects: [],
  }
  const allowedHosts = new Set(input.allowedHosts.map(host => host.toLowerCase()))
  const allowTarget = (url: URL): boolean =>
    (url.protocol === 'http:' || url.protocol === 'https:') && !url.port && !url.username && !url.password
    && allowedHosts.has(url.hostname)
    && ![...url.searchParams.keys()].some(key => signedQueryKey.test(key))
  if (!requested || !allowTarget(requested)) return renderEvidence({ ...transport, state: 'refused' })
  if (activeReads >= maxPublicReads) return renderEvidence({ ...transport, state: 'busy' })

  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout
  activeReads++
  try {
    const response = await publicFetch(requested, {
      method: 'GET', headers: { accept: 'text/html, application/xhtml+xml' },
      credentials: 'omit', signal,
    }, {
      allowTarget,
      onRedirect: ({ from, to, status }) => transport.redirects.push({ from: cleanUrl(from), to: cleanUrl(to), status }),
    })
    const final = new URL(response.url || transport.redirects.at(-1)?.to || requested.href)
    const contentType = response.headers.get('content-type')
    const robots = response.headers.get('x-robots-tag')
    transport.finalUrl = cleanUrl(final)
    transport.status = response.status
    const retryAfter = response.headers.get('retry-after')
    if (response.status === 429 || retryAfter !== null) {
      const delay = retryAfterDelayMs({ retryAfter })
      transport.retryAfterMs = delay !== null && Number.isSafeInteger(delay) ? delay : null
    }
    transport.contentType = contentType
    const mime = contentType?.split(';')[0]?.trim().toLowerCase()
    if (mime !== 'text/html' && mime !== 'application/xhtml+xml') {
      await response.body?.cancel().catch(() => {})
      const headerHash = createHash('sha256').update(JSON.stringify([transport.finalUrl, robots])).digest('hex')
      const headers = extractWebflowHtml('', final, allowedHosts, headerHash, robots)
      return renderEvidence({ ...transport, state: 'non-html' }, headers)
    }

    const { bytes, truncated } = await readBoundedBody(response)
    const contentHash = createHash('sha256').update(bytes).digest('hex')
    const sections = extractWebflowHtml(htmlText(bytes, contentType ?? ''), final, allowedHosts, contentHash, robots)
    const partial = truncated || response.status === 206 || sections.schema.some(block => block.state === 'truncated')
    return renderEvidence({
      ...transport, contentHash,
      state: partial ? 'truncated' : 'available',
      coverage: partial ? 'partial' : 'complete',
    }, sections)
  } catch (error) {
    return renderEvidence({ ...transport, state: error instanceof EgressRefusedError ? 'refused' : 'unavailable' })
  } finally {
    activeReads--
  }
}
