import { promisify } from 'node:util'
import zlib from 'node:zlib'
import type { FastifyInstance } from 'fastify'

const gzipAsync = promisify(zlib.gzip)
const brotliAsync = promisify(zlib.brotliCompress)

const MIN_COMPRESS_BYTES = 1024
const MAX_INLINE_BYTES = 16 * 1024

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Send small results before the next CPU-bound request starts. */
    inlineCompression?: boolean
  }
}

const COMPRESSIBLE_CONTENT_TYPE = /^(?:text\/|application\/(?:json|javascript|xml|x-javascript|xhtml\+xml)|image\/svg\+xml)|\+(?:json|xml)(?:;|$)/i

function isCompressibleContentType(header: unknown): boolean {
  if (typeof header !== 'string') return false
  const mediaType = header.split(';', 1)[0]?.trim() ?? ''
  return COMPRESSIBLE_CONTENT_TYPE.test(mediaType)
}

function acceptsEncoding(acceptEncoding: string, token: 'br' | 'gzip'): boolean {
  const parts = acceptEncoding.toLowerCase().split(',')
  for (const raw of parts) {
    const [name, ...params] = raw.trim().split(';')
    if (name?.trim() !== token) continue
    let q = 1
    for (const param of params) {
      const [k, v] = param.trim().split('=')
      if (k?.trim() === 'q' && v !== undefined) {
        const parsed = Number.parseFloat(v.trim())
        if (Number.isFinite(parsed)) q = parsed
      }
    }
    if (q > 0) return true
  }
  return false
}

function appendVary(existing: unknown, value: string): string {
  if (typeof existing !== 'string' || existing.trim().length === 0) return value
  const tokens = existing.split(',').map(t => t.trim().toLowerCase())
  if (tokens.includes(value.toLowerCase()) || tokens.includes('*')) return existing
  return `${existing}, ${value}`
}

/**
 * Lightweight, zero-dependency HTTP response compression (`br` / `gzip`) via
 * Node's zlib threadpool by default. Only compresses buffered text/JSON/HTML/JS
 * responses >= 1 KiB when the caller advertises support via `Accept-Encoding`.
 * Skips SSE streams, already-encoded payloads, and 204/304 responses.
 */
export function registerResponseCompression(app: FastifyInstance): void {
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.method === 'HEAD') return payload
    if (payload === null || payload === undefined) return payload
    if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) return payload
    if (reply.statusCode < 200 || reply.statusCode === 204 || reply.statusCode === 304) {
      return payload
    }
    if (reply.getHeader('content-encoding')) return payload

    const contentType = reply.getHeader('content-type')
    if (!isCompressibleContentType(contentType)) return payload

    reply.header('vary', appendVary(reply.getHeader('vary'), 'Accept-Encoding'))

    const acceptHeader = request.headers['accept-encoding']
    const acceptEncoding = Array.isArray(acceptHeader)
      ? acceptHeader.join(',')
      : acceptHeader
    if (!acceptEncoding) return payload

    const raw = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload
    if (raw.byteLength < MIN_COMPRESS_BYTES) return payload

    let encoding: 'br' | 'gzip' | null = null
    if (acceptsEncoding(acceptEncoding, 'br')) encoding = 'br'
    else if (acceptsEncoding(acceptEncoding, 'gzip')) encoding = 'gzip'
    if (!encoding) return payload

    // A burst of synchronous summary reads can keep the event loop busy
    // well after the first worker finishes. Bound inline work by both route
    // and size so a ready row can reach the browser before its siblings.
    const inline = request.routeOptions.config.inlineCompression && raw.byteLength <= MAX_INLINE_BYTES
    const brotli = inline ? zlib.brotliCompressSync : brotliAsync
    const gzip = inline ? zlib.gzipSync : gzipAsync
    const compressed = encoding === 'br'
      ? await brotli(raw, {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
          },
        })
      : await gzip(raw, { level: zlib.constants.Z_BEST_SPEED })

    if (compressed.byteLength >= raw.byteLength) return payload

    reply.removeHeader('content-length')
    reply.header('content-encoding', encoding)
    return compressed
  })
}
