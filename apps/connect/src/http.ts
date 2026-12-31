import type { IncomingMessage, ServerResponse } from 'node:http'
import { isIPv6, isIP } from 'node:net'

export class HttpError extends Error {
  constructor(readonly status: number) { super(`HTTP ${status}`) }
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(body))
}

export async function readBody(req: IncomingMessage, max: number): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk as Buffer)
    size += buffer.length
    if (size > max) throw new HttpError(413)
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Who a request counts against. Each trusted proxy appends the address it saw
 * to `X-Forwarded-For`, so the visitor is that many entries from the right.
 * Anything further left is the visitor's own claim. One IPv6 customer holds a
 * whole /64, so it counts as one.
 */
export function visitorKey(remote: string | undefined, forwarded: string | undefined, trustedProxies: number): string {
  const seen = trustedProxies > 0 ? forwarded?.split(',').at(-trustedProxies)?.trim() : undefined
  const address = seen && isIP(seen) ? seen : remote ?? 'unknown'
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1]
  if (mapped) return mapped
  if (!isIPv6(address)) return address
  const [head, tail] = new URL(`http://[${address.split('%')[0]}]`).hostname.slice(1, -1).split('::') as [string, string?]
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
  return `${groups.slice(0, 4).join(':')}::/64`
}

/** Fixed one-minute windows. When full, the oldest visitor is forgotten rather than a new one refused. */
export class RateLimit {
  readonly #windows = new Map<string, { start: number; count: number }>()

  constructor(private readonly perMinute: number, private readonly maxVisitors = 50_000) {}

  allows(key: string, now = Date.now()): boolean {
    let window = this.#windows.get(key)
    if (!window || now - window.start >= 60_000) {
      this.#windows.delete(key)
      if (this.#windows.size >= this.maxVisitors) this.#windows.delete(this.#windows.keys().next().value!)
      window = { start: now, count: 0 }
      this.#windows.set(key, window)
    }
    return ++window.count <= this.perMinute
  }
}
