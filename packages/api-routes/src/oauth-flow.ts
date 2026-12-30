import crypto from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { quotaExceeded, type ConnectionMethod } from '@canonry/canonry-contracts'
import { oauthStartAttribution } from './connection-telemetry.js'
import { buildSignedGoogleOAuthState, GOOGLE_OAUTH_STATE_MAX_AGE_MS } from './google-oauth-state.js'
import { cookieIsSecure, parseCookieHeader } from './user-session.js'

// A sign-in that a project starts and the provider's public callback finishes (`google.ts`, `bing-sign-in.ts`).

const OAUTH_PENDING_FLOW_MAX = 256
const OPAQUE_NONCE_PATTERN = /^[\w-]{43}$/

function canStartOAuthFlow(activeCount: number, replacesExisting: boolean): boolean {
  return activeCount < OAUTH_PENDING_FLOW_MAX || replacesExisting
}

function oauthCanBindBrowserCookie(
  viaCookie: boolean,
  sameHostname: boolean,
  redirectIsHttps: boolean,
  requestIsHttps: boolean,
): boolean {
  return viaCookie && sameHostname && redirectIsHttps === requestIsHttps
}

function oauthPendingFlowAction(
  hasFlow: boolean,
  requiresBrowserBinding: boolean,
  browserCookieMatches: boolean,
  isCurrentGeneration: boolean,
  fieldsMatch: boolean,
  expired: boolean,
): 'missing' | 'preserve-unmatched-browser' | 'reject-and-burn' | 'accept' {
  if (!hasFlow) return 'missing'
  if (requiresBrowserBinding && !browserCookieMatches) return 'preserve-unmatched-browser'
  if (!isCurrentGeneration || !fieldsMatch || expired) return 'reject-and-burn'
  return 'accept'
}

/** S256 PKCE pair. The verifier is 43 base64url characters of randomness. */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export interface OAuthFlowState<T extends string> {
  nonce: string
  projectId: string
  projectName: string
  domain: string
  /** The connection this sign-in makes, such as `gsc` or `bing`. */
  type: T
  propertyId: string | undefined
  redirectUri: string
  instanceAdministrator: boolean
}

export interface PendingOAuthFlow<T extends string, C = null> extends OAuthFlowState<T> {
  /** What the callback needs and the browser must not see, such as a PKCE verifier. */
  context: C
  generation: string
  expiresAtMs: number
  /** Separate browser-held secret for cookie-initiated starts; never in authUrl/state. */
  browserNonce: string | null
  cookiePath: string
  cookieSecure: boolean
}

export function sameOpaqueNonce(actual: string | undefined, expected: string): boolean {
  if (!actual || !OPAQUE_NONCE_PATTERN.test(actual)) return false
  const actualBuffer = Buffer.from(actual)
  const expectedBuffer = Buffer.from(expected)
  return actualBuffer.length === expectedBuffer.length
    && crypto.timingSafeEqual(actualBuffer, expectedBuffer)
}

function appendSetCookie(reply: FastifyReply, value: string): void {
  const current = reply.getHeader('set-cookie')
  const cookies = Array.isArray(current)
    ? current.map(String)
    : current === undefined ? [] : [String(current)]
  reply.header('set-cookie', [...cookies, value])
}

function resolveOAuthBrowserContext(request: FastifyRequest): { hostname: string; isHttps: boolean } | null {
  const originHeader = request.headers.origin
  if (typeof originHeader === 'string' && originHeader && originHeader !== 'null') {
    try {
      const parsed = new URL(originHeader)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { hostname: parsed.hostname.toLowerCase(), isHttps: parsed.protocol === 'https:' }
      }
    } catch {
      return null
    }
  }
  const refererHeader = request.headers.referer
  if (typeof refererHeader === 'string' && refererHeader) {
    try {
      const parsed = new URL(refererHeader)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { hostname: parsed.hostname.toLowerCase(), isHttps: parsed.protocol === 'https:' }
      }
    } catch {
      return null
    }
  }
  const hostHeader = request.headers.host
  if (typeof hostHeader === 'string' && hostHeader) {
    try {
      const parsed = new URL(`http://${hostHeader}`)
      return { hostname: parsed.hostname.toLowerCase(), isHttps: cookieIsSecure(request, undefined) }
    } catch {
      return null
    }
  }
  return null
}

/** Escapes text for the small HTML pages a callback answers with. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

/**
 * The OAuth callback is public so the provider can deliver the authorization
 * code. Signed state proves integrity and TTL, while this bounded process-local
 * store makes each state single-use, invalidates superseded or disconnected
 * flows, and binds cookie-initiated browser starts to an HttpOnly cookie
 * without breaking CLI/MCP Bearer starts.
 */
export class PendingOAuthFlows<T extends string, C = null> {
  #flows = new Map<string, PendingOAuthFlow<T, C>>()
  #currentGenerations = new Map<string, string>()

  constructor(
    /** The connections this provider's sign-in makes. A state that names another is refused. */
    private readonly types: readonly T[],
    private readonly provider: { name: string; cookiePrefix: string },
  ) {}

  /**
   * Registers a start and returns the provider's sign-in address.
   *
   * The OAuth state is bound to the *initiating project* (by id and name) and a
   * single-use nonce in addition to the domain. The callback re-validates all
   * fields against the process-local pending flow so a captured state cannot
   * be replayed or cross-project-attached.
   */
  start(request: FastifyRequest, reply: FastifyReply, input: {
    project: { id: string; name: string; canonicalDomain: string }
    type: T
    propertyId?: string
    redirectUri: string
    /** Cookie path when the redirect address has none that a cookie can carry. */
    callbackPath: string
    instanceAdministrator: boolean
    stateSecret: string
    authorizeUrl: (state: string) => string
    context: C
    /** For telemetry: the callback reports the method its start chose. */
    method?: ConnectionMethod
  }): string {
    const { project, type, propertyId, redirectUri, instanceAdministrator } = input
    const redirect = new URL(redirectUri)
    const nowMs = Date.now()
    const nonce = crypto.randomBytes(32).toString('base64url')
    const browserContext = request.principal?.viaCookie ? resolveOAuthBrowserContext(request) : null
    const redirectIsHttps = redirect.protocol === 'https:'
    const bindBrowserCookie = oauthCanBindBrowserCookie(
      request.principal?.viaCookie === true,
      browserContext !== null && browserContext.hostname === redirect.hostname.toLowerCase(),
      redirectIsHttps,
      browserContext?.isHttps === true,
    )
    const browserNonce = bindBrowserCookie ? crypto.randomBytes(32).toString('base64url') : null
    const state = buildSignedGoogleOAuthState(
      {
        projectId: project.id,
        projectName: project.name,
        ...(instanceAdministrator ? { instanceAdministrator: true } : {}),
        domain: project.canonicalDomain,
        type,
        propertyId,
        redirectUri,
        nonce,
        // The browser finishes the flow, so the callback reports the surface that started it.
        ...oauthStartAttribution(),
        ...(input.method ? { method: input.method } : {}),
      },
      input.stateSecret,
      nowMs,
    )

    const authUrl = input.authorizeUrl(state)
    const cookiePath = redirect.pathname && !/[;\r\n]/.test(redirect.pathname) ? redirect.pathname : input.callbackPath
    this.create({
      nonce,
      generation: crypto.randomUUID(),
      projectId: project.id,
      projectName: project.name,
      domain: project.canonicalDomain,
      type,
      propertyId,
      redirectUri,
      instanceAdministrator,
      context: input.context,
      expiresAtMs: nowMs + GOOGLE_OAUTH_STATE_MAX_AGE_MS,
      browserNonce,
      cookiePath,
      cookieSecure: redirectIsHttps,
    }, nowMs)

    if (browserNonce !== null) this.setBindingCookie(reply, { nonce, cookiePath, cookieSecure: redirectIsHttps }, browserNonce)
    reply.header('cache-control', 'no-store')
    return authUrl
  }

  /** The flow a verified state names, or null when it does not describe one of this provider's. */
  parse(stateData: Record<string, unknown>): OAuthFlowState<T> | null {
    const { projectId, projectName, domain, propertyId, redirectUri, nonce, instanceAdministrator } = stateData
    const type = this.types.find(candidate => candidate === stateData.type)
    if (
      typeof projectId !== 'string' || projectId.length === 0
      || typeof projectName !== 'string' || projectName.length === 0
      || typeof domain !== 'string' || domain.length === 0
      || type === undefined
      || (propertyId !== undefined && typeof propertyId !== 'string')
      || typeof redirectUri !== 'string' || redirectUri.length === 0
      || typeof nonce !== 'string' || !OPAQUE_NONCE_PATTERN.test(nonce)
      || (instanceAdministrator !== undefined && typeof instanceAdministrator !== 'boolean')
    ) {
      return null
    }
    return {
      nonce,
      projectId,
      projectName,
      domain,
      type,
      propertyId,
      redirectUri,
      instanceAdministrator: instanceAdministrator === true,
    }
  }

  /**
   * Consumes the flow a callback names, or returns null when there is none for
   * this browser. Call it before the first await, so concurrent or replayed
   * callbacks cannot exchange or persist a second code, and `finish` the flow
   * when the callback is done.
   */
  take(request: FastifyRequest, reply: FastifyReply, state: OAuthFlowState<T>): PendingOAuthFlow<T, C> | null {
    const flow = this.consume(state, parseCookieHeader(request.headers.cookie)[this.cookieName(state.nonce)])
    if (flow && flow.browserNonce !== null) this.setBindingCookie(reply, flow, null)
    return flow
  }

  /**
   * Consumes any matching pending flow (requiring the binding cookie when
   * browser-bound so another browser cannot DoS an in-flight start) so a
   * cancelled or denied state cannot later be replayed with `?code=`.
   */
  abandon(request: FastifyRequest, reply: FastifyReply, verifiedState: Record<string, unknown> | null): void {
    const state = verifiedState && this.parse(verifiedState)
    const flow = state && this.take(request, reply, state)
    if (flow) this.finish(flow)
  }

  revoke(domain: string, type: T): void {
    const key = this.slotKey(domain, type)
    for (const [nonce, flow] of this.#flows) {
      if (this.slotKey(flow.domain, flow.type) === key) this.#flows.delete(nonce)
    }
    this.#currentGenerations.delete(key)
  }

  isCurrent(flow: PendingOAuthFlow<T, C>): boolean {
    return this.#currentGenerations.get(this.slotKey(flow.domain, flow.type)) === flow.generation
  }

  finish(flow: PendingOAuthFlow<T, C>): void {
    const key = this.slotKey(flow.domain, flow.type)
    if (this.#currentGenerations.get(key) === flow.generation) this.#currentGenerations.delete(key)
  }

  private create(flow: PendingOAuthFlow<T, C>, nowMs: number): void {
    this.prune(nowMs)
    const key = this.slotKey(flow.domain, flow.type)
    const replacesExisting = [...this.#flows.values()].some(existing =>
      this.slotKey(existing.domain, existing.type) === key)
    if (!canStartOAuthFlow(this.#flows.size, replacesExisting)) {
      throw quotaExceeded(`${this.provider.name} OAuth starts`)
    }
    this.revoke(flow.domain, flow.type)
    this.#currentGenerations.set(key, flow.generation)
    this.#flows.set(flow.nonce, flow)
  }

  private consume(
    state: OAuthFlowState<T>,
    browserNonce: string | undefined,
    nowMs = Date.now(),
  ): PendingOAuthFlow<T, C> | null {
    this.prune(nowMs)
    const flow = this.#flows.get(state.nonce)
    const requiresBrowserBinding = flow !== undefined && flow.browserNonce !== null
    const browserCookieMatches = flow !== undefined
      && flow.browserNonce !== null
      && sameOpaqueNonce(browserNonce, flow.browserNonce)
    const fieldsMatch = flow !== undefined
      && flow.projectId === state.projectId
      && flow.projectName === state.projectName
      && flow.domain === state.domain
      && flow.type === state.type
      && flow.propertyId === state.propertyId
      && flow.redirectUri === state.redirectUri
      && flow.instanceAdministrator === state.instanceAdministrator
    const action = oauthPendingFlowAction(
      flow !== undefined,
      requiresBrowserBinding,
      browserCookieMatches,
      flow !== undefined && this.isCurrent(flow),
      fieldsMatch,
      flow !== undefined && flow.expiresAtMs <= nowMs,
    )
    switch (action) {
      case 'missing':
      case 'preserve-unmatched-browser':
        return null
      case 'reject-and-burn':
        this.#flows.delete(state.nonce)
        if (flow) this.finish(flow)
        return null
      case 'accept':
        this.#flows.delete(state.nonce)
        return flow!
    }
  }

  private prune(nowMs: number): void {
    for (const [nonce, flow] of this.#flows) {
      if (flow.expiresAtMs <= nowMs) {
        this.#flows.delete(nonce)
        this.finish(flow)
      }
    }
  }

  private cookieName(nonce: string): string {
    return `${this.provider.cookiePrefix}${nonce}`
  }

  private setBindingCookie(
    reply: FastifyReply,
    flow: { nonce: string; cookiePath: string; cookieSecure: boolean },
    value: string | null,
  ): void {
    const parts = [
      `${this.cookieName(flow.nonce)}=${value ? encodeURIComponent(value) : ''}`,
      `Path=${flow.cookiePath}`,
      'HttpOnly',
      'SameSite=Lax',
      value ? `Max-Age=${Math.ceil(GOOGLE_OAUTH_STATE_MAX_AGE_MS / 1_000)}` : 'Max-Age=0',
    ]
    if (flow.cookieSecure) parts.push('Secure')
    appendSetCookie(reply, parts.join('; '))
  }

  // Match the exact-case domain keys that the connection stores use.
  private slotKey(domain: string, type: T): string {
    return `${domain}\u0000${type}`
  }
}
