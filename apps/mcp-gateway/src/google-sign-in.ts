import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { GatewayConfig } from '@canonry/canonry-config'
import { CANONRY_GOOGLE_APP_SOURCES, isGoogleSignInReturnAddress, isLoopbackHttpUrl } from '@canonry/canonry-contracts'
import { exchangeCode, getAuthUrl, GoogleAuthError, GSC_READONLY_SCOPE, refreshAccessToken, type GoogleTokenResponse } from '@canonry/canonry-integration-google'
import { renderGoogleSignInEnded, renderGoogleSignInPage } from './consent.js'
import { UpstreamError } from './upstream.js'

// Google sign-in for Canonry installs that have no Google app of their own.
// The secret of Canonry's app stays here. An install starts at /google/start,
// gets a one-time code back in the browser, and trades it at /google/token.
// Sign-ins in progress live in memory only, and no Google token is kept.

const FLOW_TTL_MS = 10 * 60_000
const CODE_TTL_MS = 5 * 60_000
const MAX_ENTRIES = 10_000
const MAX_STATE_LENGTH = 4096
/** 32 random bytes, or a SHA-256 digest, in base64url. */
const opaque = /^[\w-]{43}$/

/** Google's refusal of a code or refresh token itself, as the Google client words it. */
const usedOrExpired = /^Token (?:exchange|refresh) failed \(4\d\d\): invalid_grant\b/

interface Flow { returnTo: string; state: string; challenge: string; verifier: string; browser: string }
interface IssuedCode { googleCode: string; verifier: string; returnTo: string; challenge: string }

const secret = () => randomBytes(32).toString('base64url')
const s256 = (value: string) => createHash('sha256').update(value).digest('base64url')
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** Bounded, expiring entries that can each be taken once. */
class OneTimeEntries<T> {
  readonly #entries = new Map<string, { value: T; expiresAt: number }>()

  constructor(private readonly ttlMs: number) {}

  add(value: T): string {
    const now = Date.now()
    // Insertion order is expiry order, because every entry lives equally long.
    for (const [id, entry] of this.#entries) {
      if (entry.expiresAt > now) break
      this.#entries.delete(id)
    }
    if (this.#entries.size >= MAX_ENTRIES) throw new UpstreamError(503)
    const id = secret()
    this.#entries.set(id, { value, expiresAt: now + this.ttlMs })
    return id
  }

  peek(id: string): T | undefined {
    const entry = this.#entries.get(id)
    return entry && entry.expiresAt > Date.now() ? entry.value : undefined
  }

  take(id: string): T | undefined {
    const value = this.peek(id)
    this.#entries.delete(id)
    return value
  }
}

function withParams(address: string, params: Record<string, string>): string {
  const url = new URL(address)
  url.search = new URLSearchParams(params).toString()
  return url.toString()
}

export function createGoogleSignIn(config: GatewayConfig, client: { clientId: string; clientSecret: string }) {
  const flows = new OneTimeEntries<Flow>(FLOW_TTL_MS)
  const codes = new OneTimeEntries<IssuedCode>(CODE_TTL_MS)
  const callback = `${config.issuer}/google/callback`
  const cookieName = config.development ? 'canonry_google' : '__Host-canonry_google'

  const browserOf = (req: IncomingMessage): string | undefined => {
    const value = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1)
    return value && opaque.test(value) ? value : undefined
  }
  const redirect = (res: ServerResponse, location: string) => {
    res.writeHead(303, { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
    res.end()
  }
  const showPage = (res: ServerResponse, status: number, render: (nonce: string) => string) => {
    const nonce = secret()
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; font-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
      'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
    })
    res.end(render(nonce))
  }
  const answer = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }

  function start(req: IncomingMessage, res: ServerResponse, query: URLSearchParams): void {
    const returnTo = query.get('return_to') ?? ''
    const state = query.get('state') ?? ''
    const challenge = query.get('code_challenge') ?? ''
    if (!CANONRY_GOOGLE_APP_SOURCES.some(source => source === query.get('source'))
      || !isGoogleSignInReturnAddress(returnTo)
      || !state || state.length > MAX_STATE_LENGTH
      || query.get('code_challenge_method') !== 'S256' || !opaque.test(challenge)) throw new UpstreamError(400)

    // Only the browser that starts a sign-in can finish it, so nobody can hand someone else a half-done one.
    const browser = browserOf(req) ?? secret()
    const verifier = secret()
    const flow = flows.add({ returnTo, state, challenge, verifier, browser })
    res.setHeader('set-cookie', `${cookieName}=${browser}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${FLOW_TTL_MS / 1000}${config.development ? '' : '; Secure'}`)
    const google = getAuthUrl(client.clientId, callback, [GSC_READONLY_SCOPE], flow, s256(verifier))
    // The person's own computer needs no question. Any other address could belong to anyone, so the page names it.
    if (isLoopbackHttpUrl(returnTo)) { redirect(res, google); return }
    showPage(res, 200, nonce => renderGoogleSignInPage({
      nonce, host: new URL(returnTo).host, continueUrl: google,
      cancelUrl: withParams(returnTo, { error: 'access_denied', state }),
    }))
  }

  function finish(req: IncomingMessage, res: ServerResponse, query: URLSearchParams): void {
    const id = query.get('state') ?? ''
    const browser = browserOf(req)
    const waiting = flows.peek(id)
    // Another browser must not use up a sign-in that is still in progress.
    if (!waiting || !browser || !same(waiting.browser, browser)) { showPage(res, 400, renderGoogleSignInEnded); return }
    flows.take(id)
    const googleCode = query.get('code')
    if (query.has('error') || !googleCode) {
      redirect(res, withParams(waiting.returnTo, { error: 'access_denied', state: waiting.state }))
      return
    }
    const code = codes.add({ googleCode, verifier: waiting.verifier, returnTo: waiting.returnTo, challenge: waiting.challenge })
    redirect(res, withParams(waiting.returnTo, { code, state: waiting.state }))
  }

  async function token(res: ServerResponse, form: URLSearchParams, recordError: (error: unknown) => void): Promise<void> {
    const invalidGrant = () => answer(res, 400, { error: 'invalid_grant', error_description: 'The Google sign-in expired or was removed.' })
    let request: () => Promise<GoogleTokenResponse>
    if (form.get('grant_type') === 'authorization_code') {
      const issued = codes.take(form.get('code') ?? '')
      if (!issued || issued.returnTo !== form.get('redirect_uri') || !same(issued.challenge, s256(form.get('code_verifier') ?? ''))) { invalidGrant(); return }
      request = () => exchangeCode(client, issued.googleCode, callback, issued.verifier)
    } else {
      const refreshToken = form.get('refresh_token')?.trim()
      if (form.get('grant_type') !== 'refresh_token' || !refreshToken) { answer(res, 400, { error: 'invalid_request' }); return }
      request = () => refreshAccessToken(client, refreshToken)
    }
    try {
      const { access_token, refresh_token, expires_in, scope, token_type } = await request()
      answer(res, 200, { access_token, refresh_token, expires_in, scope, token_type })
    } catch (error) {
      const refusal = error instanceof GoogleAuthError ? error : undefined
      if (refusal && usedOrExpired.test(refusal.message)) { invalidGrant(); return }
      // Anything else is this service's or Google's problem. The caller must keep its connection and try later.
      const status = refusal?.statusCode === 429 ? 429 : 503
      recordError(new UpstreamError(status, refusal ? 'upstream_http_error' : 'upstream_network_error'))
      answer(res, status, { error: 'temporarily_unavailable', error_description: "Canonry's Google sign-in is not available right now. Try again later." })
    }
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL, readBody: () => Promise<string>, recordError: (error: unknown) => void): Promise<void> => {
    const handler = { '/google/start': 'GET', '/google/callback': 'GET', '/google/token': 'POST' }[url.pathname]
    if (!handler) throw new UpstreamError(404)
    if (req.method !== handler) throw new UpstreamError(405)
    if (url.pathname === '/google/start') start(req, res, url.searchParams)
    else if (url.pathname === '/google/callback') finish(req, res, url.searchParams)
    else await token(res, new URLSearchParams(await readBody()), recordError)
  }
}
