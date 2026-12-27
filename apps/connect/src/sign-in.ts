import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ConnectConfig } from '@canonry/canonry-config'
import { GOOGLE_SOURCE_NAMES, isGoogleSignInReturnAddress, isLoopbackHttpUrl, type GoogleConnectionType } from '@canonry/canonry-contracts'
import { exchangeCode, getAuthUrl, GoogleAuthError, GSC_READONLY_SCOPE, refreshAccessToken, type GoogleTokenResponse } from '@canonry/canonry-integration-google'
import { GA4_SCOPE } from '@canonry/canonry-integration-google-analytics'
import { HttpError, json } from './http.js'
import { renderSignInEnded, renderSignInPage } from './pages.js'

// Google sign-in for Canonry installs that have no Google app of their own.
// The secret of Canonry's app stays here. An install starts at /google/start,
// gets a code back in the browser, and trades it at /google/token.
//
// Nothing is remembered between requests. A sign-in in progress lives sealed in
// the browser's cookie, and Google's code travels sealed inside the install's,
// so a restart or a second copy of the service breaks no sign-in.

const FLOW_TTL_MS = 10 * 60_000
const CODE_TTL_MS = 5 * 60_000
/** Browsers drop a larger cookie. */
const MAX_COOKIE_LENGTH = 3800
/** 32 random bytes, or a SHA-256 digest, in base64url. */
const opaque = /^[\w-]{43}$/
/** Google's refusal of a code or refresh token itself, as the Google client words it. */
const usedOrExpired = /^Token (?:exchange|refresh) failed \(4\d\d\): invalid_grant\b/

/** What each source asks Google for. Each is a sign-in of its own, and each only reads. */
const readOnlyScopes: Partial<Record<GoogleConnectionType, string>> = { gsc: GSC_READONLY_SCOPE, ga4: GA4_SCOPE }

/** What an operator has to know about a failed token request. A refused app means a wrong ID or secret here. */
export type Problem = 'google_refused_app' | 'google_unavailable'

interface Flow { id: string; returnTo: string; state: string; challenge: string; verifier: string }
interface IssuedCode { googleCode: string; verifier: string; returnTo: string; challenge: string }

const secret = () => randomBytes(32).toString('base64url')
const s256 = (value: string) => createHash('sha256').update(value).digest('base64url')
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** Encrypts short-lived values that travel through the browser. `purpose` keeps one kind from passing as another. */
class Seal<T extends object> {
  readonly #key: Buffer
  readonly #ttlMs: number

  constructor(clientSecret: string, purpose: string, ttlMs: number) {
    // A new client secret ends the sign-ins in progress, which Google would refuse anyway.
    this.#key = Buffer.from(hkdfSync('sha256', clientSecret, '', `canonry-connect ${purpose}`, 32))
    this.#ttlMs = ttlMs
  }

  seal(value: T): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv)
    const body = Buffer.concat([cipher.update(JSON.stringify({ value, expiresAt: Date.now() + this.#ttlMs }), 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
  }

  open(sealed: string | null | undefined): T | undefined {
    const raw = Buffer.from(sealed ?? '', 'base64url')
    if (raw.length < 28) return undefined
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, raw.subarray(0, 12), { authTagLength: 16 })
      decipher.setAuthTag(raw.subarray(12, 28))
      const opened = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')) as { value: T; expiresAt: number }
      return opened.expiresAt > Date.now() ? opened.value : undefined
    } catch {
      return undefined
    }
  }
}

function withParams(address: string, params: Record<string, string>): string {
  const url = new URL(address)
  url.search = new URLSearchParams(params).toString()
  return url.toString()
}

export function createSignIn(config: ConnectConfig) {
  const client = config.google
  const flows = new Seal<Flow>(client.clientSecret, 'flow', FLOW_TTL_MS)
  const codes = new Seal<IssuedCode>(client.clientSecret, 'code', CODE_TTL_MS)
  const callback = `${config.origin}/google/callback`
  const secure = config.origin.startsWith('https:')
  const cookieName = secure ? '__Host-canonry_connect' : 'canonry_connect'

  const setCookie = (res: ServerResponse, value: string, maxAge: number) => {
    res.setHeader('set-cookie', `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`)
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

  function start(res: ServerResponse, query: URLSearchParams): void {
    const returnTo = query.get('return_to') ?? ''
    const state = query.get('state') ?? ''
    const challenge = query.get('code_challenge') ?? ''
    const source = config.sources.find(allowed => allowed === query.get('source'))
    const scope = source && readOnlyScopes[source]
    if (!scope
      || !isGoogleSignInReturnAddress(returnTo)
      || !state
      || query.get('code_challenge_method') !== 'S256' || !opaque.test(challenge)) throw new HttpError(400)

    const flow = { id: secret(), returnTo, state, challenge, verifier: secret() }
    const sealed = flows.seal(flow)
    if (sealed.length > MAX_COOKIE_LENGTH) throw new HttpError(400)
    // Only the browser that starts a sign-in can finish it, so nobody can hand someone else a half-done one.
    setCookie(res, sealed, FLOW_TTL_MS / 1000)
    const google = getAuthUrl(client.clientId, callback, [scope], flow.id, s256(flow.verifier))
    // The person's own computer needs no question. Any other address could belong to anyone, so the page names it.
    if (isLoopbackHttpUrl(returnTo)) { redirect(res, google); return }
    showPage(res, 200, nonce => renderSignInPage({
      nonce, data: GOOGLE_SOURCE_NAMES[source], host: new URL(returnTo).host, continueUrl: google,
      cancelUrl: withParams(returnTo, { error: 'access_denied', state }),
    }))
  }

  function finish(req: IncomingMessage, res: ServerResponse, query: URLSearchParams): void {
    const cookie = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1)
    const flow = flows.open(cookie)
    if (!flow || !same(flow.id, query.get('state') ?? '')) { showPage(res, 400, renderSignInEnded); return }
    setCookie(res, '', 0)
    const googleCode = query.get('code')
    if (query.has('error') || !googleCode) {
      redirect(res, withParams(flow.returnTo, { error: 'access_denied', state: flow.state }))
      return
    }
    // Google accepts its code once, so the sealed one works once too.
    const code = codes.seal({ googleCode, verifier: flow.verifier, returnTo: flow.returnTo, challenge: flow.challenge })
    redirect(res, withParams(flow.returnTo, { code, state: flow.state }))
  }

  async function token(res: ServerResponse, form: URLSearchParams): Promise<Problem | undefined> {
    const invalidGrant = () => json(res, 400, { error: 'invalid_grant', error_description: 'The Google sign-in expired or was removed.' })
    let request: () => Promise<GoogleTokenResponse>
    if (form.get('grant_type') === 'authorization_code') {
      const issued = codes.open(form.get('code'))
      if (!issued || issued.returnTo !== form.get('redirect_uri') || !same(issued.challenge, s256(form.get('code_verifier') ?? ''))) { invalidGrant(); return undefined }
      request = () => exchangeCode(client, issued.googleCode, callback, issued.verifier)
    } else {
      const refreshToken = form.get('refresh_token')?.trim()
      if (form.get('grant_type') !== 'refresh_token' || !refreshToken) { json(res, 400, { error: 'invalid_request' }); return undefined }
      request = () => refreshAccessToken(client, refreshToken)
    }
    try {
      const { access_token, refresh_token, expires_in, scope, token_type } = await request()
      json(res, 200, { access_token, refresh_token, expires_in, scope, token_type })
      return undefined
    } catch (error) {
      const refusal = error instanceof GoogleAuthError ? error : undefined
      if (refusal && usedOrExpired.test(refusal.message)) { invalidGrant(); return undefined }
      // Anything else is this service's or Google's problem. The caller must keep its connection and try later.
      json(res, refusal?.statusCode === 429 ? 429 : 503, { error: 'temporarily_unavailable', error_description: "Canonry's Google sign-in is not available right now. Try again later." })
      return refusal && /\b(?:invalid|unauthorized)_client\b/.test(refusal.message) ? 'google_refused_app' : 'google_unavailable'
    }
  }

  return { start, finish, token }
}
