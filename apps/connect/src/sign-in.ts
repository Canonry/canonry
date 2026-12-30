import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ConnectConfig } from '@canonry/canonry-config'
import { AppError, BingSignInReasons, bingSignInFailure, GOOGLE_SOURCE_NAMES, isBingSignInReturnAddress, isGoogleSignInReturnAddress, isLoopbackHttpUrl, type GoogleConnectionType } from '@canonry/canonry-contracts'
import { BING_OAUTH_READ_SCOPE, BingAuthError, bingAuthorizeUrl, exchangeBingCode, renewBingToken, type BingTokens } from '@canonry/canonry-integration-bing'
import { exchangeCode, getAuthUrl, GoogleAuthError, GSC_READONLY_SCOPE, refreshAccessToken, type GoogleTokenResponse } from '@canonry/canonry-integration-google'
import { GA4_SCOPE } from '@canonry/canonry-integration-google-analytics'
import { HttpError, json } from './http.js'
import { renderSignInEnded, renderSignInPage } from './pages.js'

// Google and Bing sign-in for Canonry installs that have no app of their own.
// The secrets of Canonry's apps stay here. An install starts at /google/start or
// /bing/start, gets a code back in the browser, and trades it at /google/token
// or /bing/token.
//
// Nothing is remembered between requests. A sign-in in progress lives sealed in
// the browser's cookie, and the provider's code travels sealed inside the install's,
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
export type Problem = `${'google' | 'bing'}_${'refused_app' | 'unavailable'}`

interface Flow { id: string; returnTo: string; state: string; challenge: string; verifier: string }
interface IssuedCode { providerCode: string; verifier: string; returnTo: string; challenge: string }

const secret = () => randomBytes(32).toString('base64url')
const s256 = (value: string) => createHash('sha256').update(value).digest('base64url')
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** What the install gets for its code or refresh token. */
interface Tokens { access_token: string; refresh_token?: string; expires_in: number; scope?: string; token_type?: string }

/** Why a provider gave no tokens. Only `grant` ends the install's connection. */
type Refusal = 'grant' | 'app' | 'busy' | 'unavailable'

/** One company that people sign in to with Canonry's app. */
interface Provider {
  id: 'google' | 'bing'
  name: string
  clientSecret: string
  cookie: string
  /** Prefix of the seal purposes, so that one provider's flow or code never passes as the other's. */
  seal: string
  isReturnAddress: (url: string) => boolean
  /** What a start asks to read and where it goes, or undefined when this service does not offer it. */
  ask: (query: URLSearchParams) => { data: string; url: (state: string, challenge: string) => string } | undefined
  exchange: (code: string, verifier: string) => Promise<Tokens>
  refresh: (refreshToken: string) => Promise<Tokens>
  refusal: (error: unknown) => Refusal
}

export function googleProvider(config: ConnectConfig): Provider {
  const client = config.google
  const callback = `${config.origin}/google/callback`
  const only = ({ access_token, refresh_token, expires_in, scope, token_type }: GoogleTokenResponse): Tokens => ({ access_token, refresh_token, expires_in, scope, token_type })
  return {
    id: 'google', name: 'Google', clientSecret: client.clientSecret, cookie: 'canonry_connect', seal: '',
    isReturnAddress: isGoogleSignInReturnAddress,
    ask: (query) => {
      const source = config.sources.find(allowed => allowed === query.get('source'))
      const scope = source && readOnlyScopes[source]
      if (!scope) return undefined
      return { data: GOOGLE_SOURCE_NAMES[source], url: (state, challenge) => getAuthUrl(client.clientId, callback, [scope], state, challenge) }
    },
    exchange: async (code, verifier) => only(await exchangeCode(client, code, callback, verifier)),
    refresh: async refreshToken => only(await refreshAccessToken(client, refreshToken)),
    refusal: (error) => {
      if (!(error instanceof GoogleAuthError)) return 'unavailable'
      if (usedOrExpired.test(error.message)) return 'grant'
      if (error.statusCode === 429) return 'busy'
      return /\b(?:invalid|unauthorized)_client\b/.test(error.message) ? 'app' : 'unavailable'
    },
  }
}

/** Bing has one source and no PKCE of its own. The install's proof key still guards the code that this service issues. */
export function bingProvider(config: ConnectConfig & { bing: NonNullable<ConnectConfig['bing']> }): Provider {
  const client = config.bing
  const callback = `${config.origin}/bing/callback`
  const wire = ({ accessToken, refreshToken, expiresInSeconds }: BingTokens): Tokens =>
    ({ access_token: accessToken, refresh_token: refreshToken, expires_in: expiresInSeconds, token_type: 'Bearer' })
  return {
    id: 'bing', name: 'Bing', clientSecret: client.clientSecret, cookie: 'canonry_connect_bing', seal: 'bing ',
    isReturnAddress: isBingSignInReturnAddress,
    ask: () => ({ data: 'Bing Webmaster Tools', url: state => bingAuthorizeUrl(client.clientId, callback, state, BING_OAUTH_READ_SCOPE) }),
    exchange: async code => wire(await exchangeBingCode(client, code, callback)),
    refresh: async refreshToken => wire(await renewBingToken(client, refreshToken)),
    refusal: (error) => {
      if (error instanceof AppError && bingSignInFailure(error)?.reason === BingSignInReasons['bing-oauth-client-refused']) return 'app'
      if (!(error instanceof BingAuthError)) return 'unavailable'
      if (/^Bing refused the sign-in request \(4\d\d\): invalid_grant\b/.test(error.message)) return 'grant'
      return error.status === 429 ? 'busy' : 'unavailable'
    },
  }
}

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

export function createSignIn(origin: string, provider: Provider) {
  const flows = new Seal<Flow>(provider.clientSecret, `${provider.seal}flow`, FLOW_TTL_MS)
  const codes = new Seal<IssuedCode>(provider.clientSecret, `${provider.seal}code`, CODE_TTL_MS)
  const secure = origin.startsWith('https:')
  const cookieName = secure ? `__Host-${provider.cookie}` : provider.cookie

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
    const asked = provider.ask(query)
    if (!asked
      || !provider.isReturnAddress(returnTo)
      || !state
      || query.get('code_challenge_method') !== 'S256' || !opaque.test(challenge)) throw new HttpError(400)

    const flow = { id: secret(), returnTo, state, challenge, verifier: secret() }
    const sealed = flows.seal(flow)
    if (sealed.length > MAX_COOKIE_LENGTH) throw new HttpError(400)
    // Only the browser that starts a sign-in can finish it, so nobody can hand someone else a half-done one.
    setCookie(res, sealed, FLOW_TTL_MS / 1000)
    const continueUrl = asked.url(flow.id, s256(flow.verifier))
    // The person's own computer needs no question. Any other address could belong to anyone, so the page names it.
    if (isLoopbackHttpUrl(returnTo)) { redirect(res, continueUrl); return }
    showPage(res, 200, nonce => renderSignInPage({
      nonce, provider: provider.name, data: asked.data, host: new URL(returnTo).host, continueUrl,
      cancelUrl: withParams(returnTo, { error: 'access_denied', state }),
    }))
  }

  function finish(req: IncomingMessage, res: ServerResponse, query: URLSearchParams): void {
    const cookie = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1)
    const flow = flows.open(cookie)
    if (!flow || !same(flow.id, query.get('state') ?? '')) { showPage(res, 400, renderSignInEnded); return }
    setCookie(res, '', 0)
    const providerCode = query.get('code')
    if (query.has('error') || !providerCode) {
      redirect(res, withParams(flow.returnTo, { error: 'access_denied', state: flow.state }))
      return
    }
    // The provider accepts its code once, so the sealed one works once too.
    const code = codes.seal({ providerCode, verifier: flow.verifier, returnTo: flow.returnTo, challenge: flow.challenge })
    redirect(res, withParams(flow.returnTo, { code, state: flow.state }))
  }

  async function token(res: ServerResponse, form: URLSearchParams): Promise<Problem | undefined> {
    const invalidGrant = () => json(res, 400, { error: 'invalid_grant', error_description: `The ${provider.name} sign-in expired or was removed.` })
    let request: () => Promise<Tokens>
    if (form.get('grant_type') === 'authorization_code') {
      const issued = codes.open(form.get('code'))
      if (!issued || issued.returnTo !== form.get('redirect_uri') || !same(issued.challenge, s256(form.get('code_verifier') ?? ''))) { invalidGrant(); return undefined }
      request = () => provider.exchange(issued.providerCode, issued.verifier)
    } else {
      const refreshToken = form.get('refresh_token')?.trim()
      if (form.get('grant_type') !== 'refresh_token' || !refreshToken) { json(res, 400, { error: 'invalid_request' }); return undefined }
      request = () => provider.refresh(refreshToken)
    }
    try {
      json(res, 200, await request())
      return undefined
    } catch (error) {
      const refusal = provider.refusal(error)
      if (refusal === 'grant') { invalidGrant(); return undefined }
      // Anything else is this service's or the provider's problem. The caller must keep its connection and try later.
      json(res, refusal === 'busy' ? 429 : 503, { error: 'temporarily_unavailable', error_description: `Canonry's ${provider.name} sign-in is not available right now. Try again later.` })
      return `${provider.id}_${refusal === 'app' ? 'refused_app' : 'unavailable'}`
    }
  }

  return { start, finish, token }
}
