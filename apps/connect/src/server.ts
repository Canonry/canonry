import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { ConnectConfig } from '@canonry/canonry-config'
import { HttpError, json, RateLimit, readBody, visitorKey } from './http.js'
import { font, fontPath } from './pages.js'
import { createSignIn, type Problem } from './sign-in.js'

const REQUESTS_PER_MINUTE = 120
const MAX_BODY_BYTES = 16 * 1024
const REQUEST_TIMEOUT_MS = 30_000

const routes = { '/google/start': 'GET', '/google/callback': 'GET', '/google/token': 'POST' } as const
type Route = keyof typeof routes

/** A fixed route name, never the URL, which carries codes and states. */
export interface AuditEvent { event: 'request'; route: Route | '/health' | 'other'; status: number; durationMs: number; problem?: Problem }

export function createConnectServer(config: ConnectConfig, audit: (event: AuditEvent) => void = () => {}) {
  const signIn = createSignIn(config)
  const limit = new RateLimit(REQUESTS_PER_MINUTE)
  const host = new URL(config.origin).host

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now()
    const url = URL.parse(req.url ?? '/', config.origin)
    const path = url?.pathname ?? ''
    const route = Object.hasOwn(routes, path) ? path as Route : undefined
    let problem: Problem | undefined
    res.once('close', () => audit({
      event: 'request', route: route ?? (path === '/health' ? path : 'other'), status: res.statusCode, durationMs: Date.now() - started,
      ...(problem ? { problem } : {}),
    }))
    // A health probe calls the container by its own address.
    if (path === '/health') { json(res, 200, { status: 'ok', service: 'canonry-connect' }); return }
    if (!url || req.headers.host !== host) throw new HttpError(400)
    if (!limit.allows(visitorKey(req.socket.remoteAddress, req.headersDistinct['x-forwarded-for']?.join(','), config.trustedProxies))) {
      res.setHeader('retry-after', '60')
      json(res, 429, { error: 'rate_limited' })
      return
    }
    if (path === fontPath && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'content-type': 'font/woff2', 'content-length': font.length, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' })
      res.end(req.method === 'HEAD' ? undefined : font)
      return
    }
    if (!route) throw new HttpError(404)
    if (req.method !== routes[route]) throw new HttpError(405)
    if (route === '/google/start') signIn.start(res, url.searchParams)
    else if (route === '/google/callback') signIn.finish(req, res, url.searchParams)
    else problem = await signIn.token(res, new URLSearchParams(await readBody(req, MAX_BODY_BYTES)))
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (res.headersSent) { res.destroy(); return }
      json(res, error instanceof HttpError ? error.status : 500, { error: 'request_failed' })
    })
  })
  server.requestTimeout = REQUEST_TIMEOUT_MS
  server.headersTimeout = REQUEST_TIMEOUT_MS
  return server
}
