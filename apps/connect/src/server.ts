import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { ConnectConfig } from '@canonry/canonry-config'
import { HttpError, json, RateLimit, readBody, visitorKey } from './http.js'
import { font, fontPath } from './pages.js'
import { bingProvider, createSignIn, googleProvider, type Problem } from './sign-in.js'

const REQUESTS_PER_MINUTE = 120
const MAX_BODY_BYTES = 16 * 1024
const REQUEST_TIMEOUT_MS = 30_000

const steps = { start: 'GET', callback: 'GET', token: 'POST' } as const
type Step = keyof typeof steps
type ProviderId = 'google' | 'bing'
type Route = `/${ProviderId}/${Step}`

/** A fixed route name, never the URL, which carries codes and states. */
export interface AuditEvent { event: 'request'; route: Route | '/health' | 'other'; status: number; durationMs: number; problem?: Problem }

export function createConnectServer(config: ConnectConfig, audit: (event: AuditEvent) => void = () => {}) {
  const { bing } = config
  const routes = new Map<string, { route: Route; step: Step; signIn: ReturnType<typeof createSignIn> }>()
  const offer = (id: ProviderId, signIn: ReturnType<typeof createSignIn>) => {
    for (const step of Object.keys(steps) as Step[]) routes.set(`/${id}/${step}`, { route: `/${id}/${step}`, step, signIn })
  }
  offer('google', createSignIn(config.origin, googleProvider(config)))
  // Without Bing's ID and secret, its addresses do not exist here.
  if (bing) offer('bing', createSignIn(config.origin, bingProvider({ ...config, bing })))
  const limit = new RateLimit(REQUESTS_PER_MINUTE)
  const host = new URL(config.origin).host

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now()
    const url = URL.parse(req.url ?? '/', config.origin)
    const path = url?.pathname ?? ''
    const matched = routes.get(path)
    let problem: Problem | undefined
    res.once('close', () => audit({
      event: 'request', route: matched?.route ?? (path === '/health' ? path : 'other'), status: res.statusCode, durationMs: Date.now() - started,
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
    if (!matched) throw new HttpError(404)
    const { step, signIn } = matched
    if (req.method !== steps[step]) throw new HttpError(405)
    if (step === 'start') signIn.start(res, url.searchParams)
    else if (step === 'callback') signIn.finish(req, res, url.searchParams)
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
