import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { apiKeys, oauthGrants, projects, runs, users } from '@canonry/canonry-db'
import {
  ADS_ACTIVATE_SCOPE,
  ADS_APPROVE_SCOPE,
  ADS_WRITE_SCOPE,
  authRequired,
  authInvalid,
  EMBED_QUERY_LIMIT_HEADER,
  EMBED_QUERIES_WRITE_SCOPE,
  forbidden,
  MEASUREMENT_PLAN_WRITE_SCOPE,
  isReadOnlyKey,
  intersectScopes,
  normalizeEmbedProjectTabs,
  parseEmbedQueryLimit,
  PROJECTS_WRITE_SCOPE,
  READ_ONLY_SCOPE,
  READ_SEMANTIC_OPERATIONS,
  matchOperationTemplate,
  RESEARCH_RUN_SCOPE,
  restrictedWriteScopes,
  RunKinds,
  splitList,
  UserRoles,
  USERS_READ_SCOPE,
  WILDCARD_SCOPE,
  type AppError,
  type UserRole,
} from '@canonry/canonry-contracts'
import { assertSameOriginWrite, isWriteMethod } from './same-origin.js'
import {
  anyUsersExist,
  cookieIsSecure,
  parseCookieHeader,
  resolveUserSession,
  serializeUserSessionCookie,
  USER_SESSION_COOKIE_NAME,
  type UserSessionCookieOptions,
} from './user-session.js'

function isAdsWriteRoute(url: string): boolean {
  const rest = projectRouteRest(url)
  return rest !== null && rest.startsWith('ads/')
}

/**
 * Resolved API key attached to every authenticated request. Used by scope
 * gates on sensitive routes — see `requireScope`.
 */
export interface AuthedApiKey {
  id: string
  name: string
  scopes: string[]
  /**
   * When set, the key is scoped to this single project id. The `authPlugin`
   * project gate + `assertProjectScope` enforce it. Absent/null = the
   * historical full-instance access.
   */
  projectId?: string | null
}

/**
 * Whoever is making this request.
 *
 * There are exactly two kinds and they are peers: an API key, and a person
 * signed in with a named account. Neither one gates the other, and both are
 * expressed in the SAME currency — a scope list — so every existing gate keeps
 * working unchanged. Internal diagnostics additionally require the host-only
 * operator trust grant; it is deliberately not an account role or a mintable scope.
 *
 * An admin carries `['*']`: precisely the authority the install already had,
 * now behind a sign-in. A viewer carries `['read']`, which the global write
 * gate below already understands.
 */
export interface AuthPrincipal {
  kind: 'api-key' | 'user'
  /** Present for OAuth bearers and the internal keys they delegate. */
  oauthGrantId?: string | null
  id: string
  name: string
  scopes: string[]
  projectId?: string | null
  /** Present only for a signed-in person. */
  role?: UserRole
  /** Original account behind an internal MCP credential, for durable attribution. */
  delegatedUser?: { id: string; name: string; role: UserRole }
  /**
   * The credential arrived in a COOKIE, so a browser attaches it automatically
   * and another origin can therefore cause it to be sent.
   *
   * This is deliberately separate from `kind`. The install's older shared
   * dashboard password also arrives in a cookie and resolves to a wildcard API
   * key — so a rule written against `kind` would exempt a full-authority
   * browser session from the very check that exists to protect browser
   * sessions. What matters is the carrier, not what it resolves to.
   */
  viaCookie: boolean
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Derived only from the host allowlist and direct bearer authentication. */
    operatorAccess?: boolean
    /**
     * The API key that authenticated the current request.
     * Routes that need scope checks should call
     * `requireScope(request, '<scope>')`.
     *
     * Absent when the request was authenticated by a signed-in person — see
     * `principal`, which covers both cases.
     */
    apiKey?: AuthedApiKey
    /** Whoever authenticated this request: an API key or a signed-in person. */
    principal?: AuthPrincipal
    /** True whenever `authPlugin` is active on this request's Fastify scope. */
    authEnforced?: boolean
    /**
     * Set when a viewer reached a route whose config declares `readSemantic`.
     * Only ever true for a signed-in viewer, so API-key behavior is untouched
     * by the annotation.
     */
    readSemanticGrant?: boolean
    /**
     * True when a client may be reading: the request carried
     * `x-canonry-embed-tabs`, or the server has `embedProjectTabs` configured
     * and the caller cannot write notes. Read handlers (such as project notes)
     * hide internal rows when it is set. See `readsAsClient`.
     *
     * Write refusals stay keyed on `policy.fromEmbedSurface` (the header),
     * never on this flag.
     */
    embedSurface?: boolean
  }
  interface FastifyContextConfig {
    /** Public routes and handlers that verify their own credentials opt out at registration. */
    skipInstanceAuth?: boolean

    /**
     * This route's POST does not change anything.
     *
     * A few routes are reads that have to be POSTs because the thing being read
     * is described by a body too large for a URL — compiling a proposed plan to
     * see what it would do, for instance. The blanket "no write methods for a
     * viewer" rule would otherwise refuse them, leaving a viewer unable to look
     * at the very previews that exist to be looked at.
     *
     * Set this ONLY on a route that performs no writes at all. It is the entire
     * allowance; every other write method stays refused for a viewer. It also
     * alone grants nothing to an API key. A read-only key can reach a pure
     * preview only when READ_SEMANTIC_OPERATIONS also classifies it; the
     * handler's explicit scope checks still apply.
     */
    readSemantic?: boolean

    /**
     * This route performs a paid read for a signed-in person.
     *
     * It may call a provider and persist the returned evidence, so it is NOT a
     * `readSemantic` route. This marker only lets the request reach the route's
     * explicit paid-read gate; it grants nothing by itself. API keys remain
     * subject to the method-based read-only gate.
     */
    paidRead?: boolean

    /** Explicit named mutation capability; handlers still enforce their grant. */
    writeScope?: string

    /**
     * Only a host-approved operator API key reaches this route
     * (`requireOperator`). No scope or account can grant that, so a refusal
     * here never tells the caller to create a key: a new key would be refused
     * again until the host approves it.
     */
    operatorOnly?: boolean

    /**
     * No key bound to a project may make this write, whatever its scopes: the
     * handler refuses every one (the write changes the install, or needs an
     * install administrator). Holds the factory the handler refuses with.
     *
     * The auth hook answers a project-bound key with it before any scope
     * gate. Without it the scope gate answers a narrow key first and names a
     * scope, and a key bound to the same project that holds that scope is
     * refused again. Set it only on a route whose handler refuses every
     * project-bound key; `project-bound-refusals.test.ts` probes every
     * registered write route for a missing or unenforced declaration.
     */
    projectBoundRefusal?: () => AppError

    /**
     * This route's POST is a PROTOCOL ENVELOPE, not an operation.
     *
     * A JSON-RPC transport (MCP over Streamable HTTP) carries every message —
     * including pure reads like `initialize` and `tools/list` — inside a POST.
     * The method-based read-only gate below would therefore refuse a
     * `['read']` key at the door, which defeats the entire point of handing a
     * client a read-only credential.
     *
     * WHY THIS IS SAFE, and the reason it is scoped to one route: the flag
     * lets the ENVELOPE through, never the operations inside it. The transport
     * re-dispatches each tool call as a fresh authenticated HTTP request
     * carrying the caller's own bearer, so the read-only gate, the ads gate and
     * the project-scope gate all re-apply per operation, at their normal
     * strength. Nothing reaches a handler without passing this hook again.
     *
     * Set this ONLY on a transport endpoint that does no work of its own.
     */
    transportEnvelope?: boolean
  }
}

function principalScopes(request: FastifyRequest): string[] | undefined {
  return request.principal?.scopes ?? request.apiKey?.scopes
}

/** True when the route this request landed on declared itself a pure read. */
function isReadSemanticRoute(request: FastifyRequest): boolean {
  return request.routeOptions.config.readSemantic === true
}

/** Key exemptions additionally require the shared catalog to prove a pure preview. */
function isReadOnlyPreview(request: FastifyRequest): boolean {
  return isReadSemanticRoute(request)
    && READ_SEMANTIC_OPERATIONS.has(matchOperationTemplate(request.method, request.routeOptions.url ?? request.url))
}

/** True when the route has an explicit paid-read authorization gate. */
function isPaidReadRoute(request: FastifyRequest): boolean {
  return request.routeOptions.config.paidRead === true
}

/**
 * True when this route is a JSON-RPC transport envelope rather than an
 * operation. See `transportEnvelope` above for why this exemption is sound.
 */
function isTransportEnvelopeRoute(request: FastifyRequest): boolean {
  return request.routeOptions.config.transportEnvelope === true
}

/** The connection profile is a read inside the MCP audience, not a transport exemption. */
function isMcpAuthorizationRoute(request: FastifyRequest): boolean {
  return isTransportEnvelopeRoute(request)
    || ((request.method === 'GET' || request.method === 'HEAD')
      && matchOperationTemplate('GET', request.routeOptions.url ?? request.url) === 'GET /api/v1/mcp/profile')
}

function assertPrincipalWhenAuthEnforced(request: FastifyRequest): boolean {
  if (request.principal || request.apiKey) return true
  if (request.authEnforced) throw authRequired()
  return false
}

/**
 * Reject the request unless the caller carries the named scope (or the
 * wildcard `'*'`). The wildcard is what `canonry init` writes for the
 * install's root key, and it is also what an admin account carries —
 * operators don't have to opt in to existing capabilities. Created delegate
 * keys must declare their scopes explicitly to satisfy this gate.
 */
export function requireScope(request: FastifyRequest, scope: string): void {
  // A viewer on a route that only reads is allowed through — see the
  // `readSemantic` route config above.
  if (request.readSemanticGrant) return

  if (!assertPrincipalWhenAuthEnforced(request)) return
  const scopes = principalScopes(request)
  if (!scopes) throw authRequired()
  if (scopes.includes('*') || scopes.includes(scope)) return
  if (request.principal?.kind === 'user') {
    throw forbidden(VIEWER_DENIED_MESSAGE)
  }
  throw forbidden(`This action requires the "${scope}" scope on your API key.`)
}

/** What a viewer is told when they reach something only an admin can do. */
export const VIEWER_DENIED_MESSAGE =
  'Your account has view-only access, so it cannot make this change.'

/** What a viewer is told when they reach an administrator-only screen. */
export const ADMIN_ONLY_MESSAGE =
  'Only an administrator account can use this.'

/**
 * Reject a signed-in VIEWER outright, whatever the HTTP method.
 *
 * The name says session on purpose: this asks about the role on a sign-in and
 * nothing else. An ordinary API key passes straight through, because this function never
 * reads a key's scopes — so it is NOT sufficient on its own for a surface a
 * narrow key should not reach. Pair it with `requireBroadInstanceKey` there.
 * Internal MCP keys retain their originating account's role restrictions.
 */
export function requireAdminSession(request: FastifyRequest): void {
  if (!assertPrincipalWhenAuthEnforced(request)) return
  const principal = request.principal
  const role = principal?.kind === 'user' ? principal.role : principal?.delegatedUser?.role
  if (!role || role === UserRoles.admin) return
  throw forbidden(ADMIN_ONLY_MESSAGE)
}

/** What a key bound to one project is told when its request would create a project. */
export const PROJECT_BOUND_CREATE_MESSAGE =
  'This API key is limited to one project, and cannot create projects for this install.'

/**
 * Creating a project is an install-boundary action: a principal not bound to
 * one project, an admin session (for a signed-in person), and the
 * `projects.write` grant. Every route that can create one calls this before
 * it writes, so `PUT /projects/:name` and `POST /apply` are not a way around
 * `POST /projects`. The binding is refused here, not only at the URL gate: a
 * wildcard key whose project is deleted after the gate let it through would
 * otherwise reach the upsert's create branch. Updating an existing project is
 * not gated here.
 */
export function requireProjectCreation(request: FastifyRequest): void {
  if (request.principal?.projectId || request.apiKey?.projectId) throw projectCreationRefused()
  requireAdminSession(request)
  requireScope(request, PROJECTS_WRITE_SCOPE)
}

/**
 * Gate the opt-in export of notification URLs. A project-scoped wildcard key
 * is allowed after the route's project scope check; named and read-only keys
 * never receive webhook URL material.
 */
export function requireSecretExportScope(request: FastifyRequest): void {
  requireAdminSession(request)
  const principal = request.principal
  if (!principal) return
  if (principal.kind === 'user') return
  if (principal.kind === 'api-key' && principal.scopes.includes(WILDCARD_SCOPE)) return
  throw narrowKeyRefused()
}

/** What a key narrower than the install is told on an administrator surface. */
export const NARROW_KEY_DENIED_MESSAGE =
  'This API key is narrower than the install, so it cannot use an administrator surface.'

// Refusals that a route's handler and the auth hook both answer with (see
// `projectBoundRefusal` on the route config), so a project-bound key reads the
// same refusal whichever of them answers first.

/** A key narrower than the install, on an administrator surface. */
export function narrowKeyRefused(): AppError {
  return forbidden(NARROW_KEY_DENIED_MESSAGE)
}

/** A project-bound key, on a write that would create a project. */
export function projectCreationRefused(): AppError {
  return forbidden(PROJECT_BOUND_CREATE_MESSAGE)
}

/** A project-bound key, on another project's route or entity. */
function otherProjectRefused(): AppError {
  return forbidden('This API key is scoped to a different project.')
}

function instanceAccess(
  role: UserRole | undefined,
  projectBound: boolean,
  scopes: readonly string[],
): 'admin' | 'viewer' | 'narrow' {
  if (role !== undefined && role !== UserRoles.admin) return 'viewer'
  if (projectBound || !scopes.includes(WILDCARD_SCOPE)) return 'narrow'
  return 'admin'
}

function principalInstanceAccess(principal: AuthPrincipal) {
  const role = principal.kind === 'user' ? principal.role : principal.delegatedUser?.role
  return instanceAccess(role || undefined, Boolean(principal.projectId), principal.scopes)
}

/**
 * Whether the caller is an administrator OF THE INSTALL, rather than merely a
 * credential authorized to read part of it.
 *
 * True for a signed-in administrator with full-instance wildcard authority,
 * and for the install's own full-instance wildcard key — what
 * `canonry init` writes and what the CLI and MCP present. False for a signed-in
 * viewer, and false for a NARROW key: one confined to a project, or one
 * carrying anything less than the wildcard.
 *
 * This is the question `requireAdminSession` does NOT answer. That gate reads a
 * role and nothing else, so every API key passes it. Surfaces that a narrow key
 * must not reach need both halves, which is what `requireInstanceAdministrator`
 * below enforces and what a read may consult to decide how much to disclose.
 *
 * A request with no principal at all is the un-authenticated internal path (the
 * auth plugin did not run, e.g. `skipAuth` harnesses). Treated as "auth not
 * enforced" rather than as a deny, matching `requireScope`.
 */
export function isInstanceAdministrator(request: FastifyRequest): boolean {
  const principal = request.principal
  if (!principal) return !request.authEnforced
  return principalInstanceAccess(principal) === 'admin'
}

/**
 * Reject anyone who is not an administrator of this install.
 *
 * Both halves, in the order that produces the most honest refusal: a signed-in
 * viewer is told this is an administrator screen, and a narrow key is told its
 * own breadth is the problem, because for a key the fix is a different
 * credential rather than a different account.
 */
export function requireInstanceAdministrator(request: FastifyRequest): void {
  if (!assertPrincipalWhenAuthEnforced(request)) return
  const principal = request.principal
  if (!principal) throw authRequired()
  const access = principalInstanceAccess(principal)
  if (access === 'viewer') throw forbidden(ADMIN_ONLY_MESSAGE)
  if (access !== 'admin') throw narrowKeyRefused()
}

function operatorKeyAllowed(approved: boolean, viaCookie: boolean, projectBound: boolean, delegated: boolean): boolean {
  return approved && !viaCookie && !projectBound && !delegated
}

/** Who a host may trust with its own spending. Being an administrator is not enough on an install whose customers are administrators too. */
export interface HostTrust {
  /** A direct bearer whose key id the host approved. */
  operator: boolean
  /** The account signed in on this browser, for a list the host keeps. Null for every key, a delegated one included. */
  accountId: string | null
}

export function hostTrustOf(request: FastifyRequest): HostTrust {
  const principal = request.principal
  return { operator: request.operatorAccess === true, accountId: principal?.kind === 'user' ? principal.id : null }
}

/** Operator authority is separate from customer admin roles and all API scopes. */
export function requireOperator(request: FastifyRequest): void {
  const principal = request.principal
  if (principal?.kind === 'api-key' && operatorKeyAllowed(
    request.operatorAccess === true, principal.viaCookie, Boolean(principal.projectId), Boolean(principal.delegatedUser),
  )) return
  throw operatorAccessRequired()
}

/**
 * The refusal for a caller without operator authority. Only the host can
 * approve an operator key, so the next step is the host operator, never a
 * new key: one created by the caller would be refused here again.
 */
function operatorAccessRequired() {
  const remediation = 'Contact the host operator.'
  return forbidden(
    `This operation needs a host-approved operator API key, which customer accounts and scopes cannot grant. ${remediation}`,
    { reason: 'operator-access-required', remediation },
  )
}

function grantsPaidRead(scopes: readonly string[], allowedScopes: readonly string[]): boolean {
  return scopes.some(scope => scope === WILDCARD_SCOPE || allowedScopes.includes(scope))
}

/**
 * Reject a credential that must not be able to SPEND on the operator's behalf.
 *
 * Some reads are not free: they fan out into billed provider calls. The
 * method-based gate only sees the HTTP verb, so a GET that costs money looks
 * exactly like one that does not.
 *
 * Stated as an ALLOW list on purpose, mirroring `requireBroadInstanceKey`. The
 * previous version asked one DENY question — "is this key read-only" — and a
 * key that was merely narrow (scoped to something unrelated, e.g.
 * `users.read`) sailed straight through: it never opted into the `read` token,
 * so `isReadOnlyKey` said no, and "not read-only" was treated as "may spend."
 * Deny lists silently widen every time a new scope is invented; an allow list
 * does not.
 *
 * So: the wildcard, or a scope explicitly about ads. Nothing else — including
 * a key that merely isn't marked read-only, and including an empty scope
 * list. "Read-only" is a statement about Canonry's own data; it was never a
 * licence to spend, and now neither is silence.
 */
export function requirePaidReadScope(request: FastifyRequest, allowedScopes: readonly string[] = [ADS_WRITE_SCOPE, ADS_APPROVE_SCOPE, ADS_ACTIVATE_SCOPE], denialMessage = 'This API key was not granted access to OpenAI Ads paid reads.'): void {
  if (!assertPrincipalWhenAuthEnforced(request)) return
  const principal = request.principal
  if (!principal || principal.kind !== 'api-key') return
  if (!grantsPaidRead(principal.scopes, allowedScopes)) throw forbidden(denialMessage)
}

function researchAccess(
  viewerSession: boolean,
  allowViewers: boolean,
  scopes: readonly string[],
): 'viewer-disabled' | 'missing-grant' | 'allowed' {
  if (viewerSession && !allowViewers) return 'viewer-disabled'
  if (scopes.includes(WILDCARD_SCOPE) || scopes.includes(RESEARCH_RUN_SCOPE)) return 'allowed'
  return 'missing-grant'
}

function principalResearchAccess(principal: AuthPrincipal, allowViewers: boolean) {
  return researchAccess(principal.kind === 'user' && principal.role === UserRoles.viewer, allowViewers, principal.scopes)
}

/**
 * Authorize an isolated research run, which reads from an answer provider,
 * spends the operator's quota, and persists the evidence.
 *
 * Signed-in administrators retain their existing access. Signed-in viewers
 * need an explicit deployment opt-in. API keys need `research.run` or the
 * wildcard root grant, so `read`, unrelated named scopes, and an
 * empty scope list all fail closed.
 */
export function canRunResearch(request: FastifyRequest, allowViewers: boolean): boolean {
  const principal = request.principal
  if (!principal) return !request.authEnforced
  return principalResearchAccess(principal, allowViewers) === 'allowed'
}

export function requireResearchGrant(
  request: FastifyRequest,
  allowViewers: boolean,
): void {
  if (!assertPrincipalWhenAuthEnforced(request)) return
  const principal = request.principal
  if (!principal) throw authRequired()

  const access = principalResearchAccess(principal, allowViewers)
  if (access === 'allowed') return
  if (access === 'viewer-disabled') {
    throw forbidden('Research queries are not enabled for viewer accounts on this deployment.')
  }
  throw forbidden('This credential was not granted the "research.run" capability.')
}

function grantsAccountAccess(scopes: readonly string[]): boolean {
  return scopes.some(scope => scope === WILDCARD_SCOPE || scope === USERS_READ_SCOPE || scope === USERS_WRITE_SCOPE)
}

/**
 * Require a key that was actually granted account administration.
 *
 * Stated as an ALLOW list on purpose. The previous version asked two deny
 * questions — "is it read-only" and "is it project-scoped" — and a key that was
 * neither sailed through: `['ads.write']`, or even `[]`, could enumerate every
 * account name, role and last sign-in. Deny lists silently widen every time a
 * new scope is invented; an allow list does not.
 *
 * So: the wildcard, or a scope explicitly about accounts. Nothing else. A
 * project-scoped key is refused whatever its scopes, because the install's
 * access list is not a single project's business.
 */
export function requireBroadInstanceKey(request: FastifyRequest): void {
  if (!assertPrincipalWhenAuthEnforced(request)) return
  const principal = request.principal
  if (!principal || principal.kind !== 'api-key') return
  if (principal.projectId) {
    throw forbidden('This API key is limited to one project, and this is an instance-wide surface.')
  }
  if (!grantsAccountAccess(principal.scopes)) {
    throw forbidden('This API key was not granted access to accounts on this install.')
  }
}

/**
 * Enforce a project-scoped key against a project id resolved from an ENTITY
 * (a run, snapshot, …) rather than the URL. The `authPlugin` project gate
 * already covers every `/projects/<name>` route; call this in the handful of
 * routes that address an entity by id (e.g. `/runs/:id`, `/screenshots/:id`)
 * AFTER loading the entity, passing the entity's `projectId`. A full-instance
 * key (no `projectId`) or an unauthenticated request passes.
 */
export function assertProjectScope(request: FastifyRequest, projectId: string): void {
  if (!assertPrincipalWhenAuthEnforced(request)) return
  const scoped = request.apiKey?.projectId
  if (scoped && scoped !== projectId) {
    throw otherProjectRefused()
  }
}

/**
 * Refuse a project-scoped key on a route whose RESPONSE inherently spans more
 * than the scoped project.
 *
 * `assertProjectScope` is not enough for these. It compares the key's project
 * against one entity, but a route that enumerates an upstream provider's
 * account tree returns whatever the operator's OAuth principal can see —
 * every client on the instance, not just the one in the URL. A key deliberately
 * narrowed to one project would otherwise read a list of unrelated clients'
 * property and account names, which is exactly the boundary that key exists to
 * draw.
 *
 * A full-instance key (no `projectId`) or a signed-in person passes.
 */
export function assertNotProjectScoped(request: FastifyRequest, what: string): void {
  if (!assertPrincipalWhenAuthEnforced(request)) return
  if (request.apiKey?.projectId) {
    throw forbidden(
      `This API key is scoped to a single project, and ${what} covers every account the connected Google principal can see. Use a full-instance key.`,
    )
  }
}

/** Google returns the account's complete Search Console or GA4 property list. */
export function requireGooglePropertyDiscovery(request: FastifyRequest): void {
  assertNotProjectScoped(request, 'listing Google properties')
  requireAdminSession(request)
  requirePaidReadScope(request, [], 'Listing Google properties requires full-instance authority to query the connected account.')
}

/**
 * Hash a raw `cnry_…` bearer token to the value stored in `api_keys.key_hash`.
 * Plain SHA-256 is sufficient here because the tokens are 128-bit random, so a
 * 64-hex digest has no brute-force exposure. Exported so the key-management
 * routes (`keys.ts`) hash newly minted keys through the exact same function the
 * auth path verifies against — never duplicate the sha256 inline.
 */
export function hashApiKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex')
}

/** OAuth-backed internal MCP credentials cannot outlive their transport cleanup indefinitely. */
export const MCP_DELEGATED_KEY_MAX_AGE_MS = 60 * 60 * 1000

export { USERS_READ_SCOPE }

/** Creating or deleting accounts. Also satisfies the read gate. */
export const USERS_WRITE_SCOPE = 'users.write'

/** Scopes a role carries. Admin is exactly today's authority, behind a sign-in. */
function scopesForRole(role: UserRole, researchAllowViewers = false): string[] {
  return role === UserRoles.admin ? [WILDCARD_SCOPE]
    : researchAllowViewers ? [READ_ONLY_SCOPE, RESEARCH_RUN_SCOPE] : [READ_ONLY_SCOPE]
}

/** Delegation must retain an actual consented scope after the account's role changes. */
function delegatedScopesForRole(role: UserRole, requested: readonly string[], researchAllowViewers = false): string[] {
  // The shared helper preserves a read fallback for legacy callers. Delegated
  // consent cannot acquire that fallback when no requested scope survives.
  const effective = intersectScopes(scopesForRole(role, researchAllowViewers), requested)
    .filter(scope => requested.includes(WILDCARD_SCOPE) || requested.includes(scope))
  if (effective.length === 0) throw forbidden('This credential no longer has any authorized scopes.')
  return effective
}

/** What an OAuth access token resolved to. */
export interface ResolvedOAuthToken {
  userId: string
  clientId: string
  grantId?: string | null
  scope: string | null
}

export interface AuthPluginOptions {
  /** Trusted deployment configuration only; empty/unset denies all operators. */
  operatorApiKeyIds?: readonly string[]
  /** Same deployment opt-in used by research admission and the dashboard. */
  researchAllowViewers?: boolean
  /**
   * Resolve a bearer that is NOT an api key as an OAuth 2.1 access token.
   *
   * Hosted MCP clients cannot present an api key at all — ChatGPT offers only
   * OAuth, no-auth, or a mix — so without this the remote MCP surface is
   * unreachable from them no matter what else is built. Tried only after the
   * api-key lookup misses, so nothing about existing keys changes.
   */
  resolveOAuthToken?: (token: string) => ResolvedOAuthToken | null

  sessionCookieName?: string
  resolveSessionApiKeyId?: (sessionId: string) => string | null | Promise<string | null>
  /** Cookie attributes for named-account sessions. Must match the sign-in routes. */
  userSessionCookie?: UserSessionCookieOptions
  /**
   * When set, the server is running in embed mode and this is the effective
   * project-tab allowlist. It is a server-side data boundary layered on top of
   * the read-only/project-scoped key: hidden tabs' API reads are rejected even
   * if a client forges the URL.
   */
  embedProjectTabs?: readonly string[]
}

function queryValue(request: FastifyRequest, key: string): string | undefined {
  const raw = (request.query as Record<string, unknown> | undefined)?.[key]
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0]
  return undefined
}

/**
 * The effective tab set to enforce for this request, or `undefined` when
 * nothing restricts it at all.
 *
 * A caller-supplied header may only NARROW the server's configured allowlist,
 * never replace or widen it — the header comes from the Embed v2 fronting
 * proxy scoping ONE embedded dashboard down to a subset of what the install
 * allows overall, not from a party trusted to name the install's allowlist
 * itself. When a configured allowlist exists, the result is its intersection
 * with the header (or the allowlist verbatim when there is no header) — this
 * can legitimately be `[]` when the header names no tab the install permits,
 * and `[]` must still be treated as an ACTIVE (maximally narrow) restriction
 * by the caller, not as "nothing to enforce".
 */
interface EmbedTabPolicy {
  tabs: string[]
  /**
   * True when THIS request carried the tab header, which only the embed render
   * proxy sets. It is the one signal that a request is actually the public
   * iframe rather than a trusted server-side caller, and the write refusal keys
   * on it.
   *
   * The instance env is an install-wide DEFAULT for what an iframe may read. It
   * says nothing about who is calling, so it must never on its own turn a
   * request into an embed-surface request.
   */
  fromEmbedSurface: boolean
}

function requestEmbedProjectTabs(
  request: FastifyRequest,
  configuredTabs: readonly string[] | undefined,
): EmbedTabPolicy | undefined {
  const headerTabs = normalizeEmbedProjectTabs(splitList(request.headers['x-canonry-embed-tabs']))
  const configured = configuredTabs && configuredTabs.length > 0 ? normalizeEmbedProjectTabs([...configuredTabs]) : undefined

  if (!configured) return headerTabs ? { tabs: headerTabs, fromEmbedSurface: true } : undefined
  if (!headerTabs) return { tabs: [...configured], fromEmbedSurface: false }
  return { tabs: headerTabs.filter((tab) => configured.includes(tab)), fromEmbedSurface: true }
}

/**
 * Whether the caller must be treated as a client looking at an embed. The render
 * proxy leaves the tab header out for dashboards on the install's default
 * sections, so on an embed install the header alone cannot tell the iframe from
 * the team. Anyone there who cannot write notes reads as a client.
 */
function readsAsClient(fromEmbedSurface: boolean, scopes: readonly string[]): boolean {
  return fromEmbedSurface || (!scopes.includes(WILDCARD_SCOPE) && !scopes.includes(PROJECTS_WRITE_SCOPE))
}

/** True when internal rows (such as team notes) must stay hidden from this caller. */
export function isEmbedSurfaceRequest(request: FastifyRequest): boolean {
  if (request.embedSurface === true) return true
  return requestEmbedProjectTabs(request, undefined) !== undefined
}

function projectRouteRest(url: string): string | null {
  const match = url.match(/\/projects\/[^/]+(?:\/([^?#]*))?$/)
  if (!match) return null
  return match[1] ?? ''
}

function isGlobalAnswerVisibilityRunsList(request: FastifyRequest, url: string): boolean {
  if (!url.endsWith('/runs')) return false
  const kind = queryValue(request, 'kind')
  return kind === RunKinds['answer-visibility']
}

function isAnswerVisibilityRunsList(request: FastifyRequest, rest: string): boolean {
  if (rest !== 'runs') return false
  const kind = queryValue(request, 'kind')
  return kind === RunKinds['answer-visibility']
}

function isAnswerVisibilityRunDetail(request: FastifyRequest, url: string): boolean {
  const runMatch = url.match(/\/runs\/([^/?#]+)$/)
  if (!runMatch) return false
  const run = request.server.db
    .select({ kind: runs.kind })
    .from(runs)
    .where(eq(runs.id, decodeURIComponent(runMatch[1]!)))
    .get()
  // Unknown ids continue downstream to the route's normal 404. Existing
  // answer-visibility ids are safe for the project dashboard evidence drawer.
  return !run || run.kind === RunKinds['answer-visibility']
}

function isProjectShellRead(request: FastifyRequest, url: string): boolean {
  if (url.endsWith('/projects')) return true
  if (isGlobalAnswerVisibilityRunsList(request, url)) return true

  const rest = projectRouteRest(url)
  if (rest === null) return isAnswerVisibilityRunDetail(request, url)

  return rest === '' || isAnswerVisibilityRunsList(request, rest)
}

function isOverviewRead(rest: string | null): boolean {
  if (rest === null) return false
  return new Set([
    'queries',
    'competitors',
    'timeline',
    'overview',
    'overview-summary',
    'visibility-report',
    'analytics/metrics',
    // Stored historical competitor evidence. Neither path calls a
    // provider and write methods are refused before the tab allowlist.
    'analytics/competitors',
    'competitor-suggestions',
    'google/gsc/coverage',
    'bing/coverage',
    'insights',
    'citations/visibility',
    'notes',
  ]).has(rest)
}

function isAgentReadinessRead(request: FastifyRequest, url: string): boolean {
  // The deprecated `technical-aeo` segment reaches the same reads, so it is
  // checked as its canonical `agent-readiness` path.
  const rest = projectRouteRest(url)?.replace(/^technical-aeo(?=\/|$)/, 'agent-readiness') ?? null
  if (rest === 'runs') {
    return queryValue(request, 'kind') === RunKinds['site-audit']
  }
  if (rest && /^agent-readiness\/runs\/[^/]+\/(?:progress|page-health-preview)$/.test(rest)) {
    return true
  }
  // The Agent Readiness trend card (`surface=site-health` is its stable token).
  // Other surfaces belong to tabs an embed cannot show.
  if (rest === 'trends') return queryValue(request, 'surface') === 'site-health'
  return rest === 'agent-readiness'
    || rest === 'agent-readiness/pages'
    || rest === 'agent-readiness/trend'
    || rest === 'agent-readiness/crawl'
    || rest === 'agent-readiness/graph'
    || rest === 'agent-readiness/subgraph'
    || rest === 'agent-readiness/path'
    || rest === 'agent-readiness/changes'
    || rest === 'agent-readiness/crawl/pages/audit'
    || rest === 'agent-readiness/crawl/pages'
    // Scan history. Only the GET reaches here; every write method is refused
    // before the tab allowlist is consulted, so the POST on this same path
    // stays out of the embed surface.
    || rest === 'agent-readiness/runs'
    || rest === 'agent-readiness/structure'
    || rest === 'agent-readiness/internal-links'
    || rest === 'agent-readiness/internal-links/neighbors'
    || rest === 'agent-readiness/dead-links'
    || rest === 'agent-readiness/issues'
    || Boolean(rest && /^agent-readiness\/issues\/[^/]+\/pages$/.test(rest))
}

/**
 * A query write from an embedded dashboard's own restricted key. The key's
 * restricted grant and the route's declared write scope already pin it to the
 * two query-tracking writes (see `applyScopedWriteGates`), and those routes
 * apply the dashboard's limit. Any other write from the iframe stays refused.
 */
function isEmbedQueryWrite(request: FastifyRequest): boolean {
  return request.routeOptions.config.writeScope === EMBED_QUERIES_WRITE_SCOPE
    && (principalScopes(request) ?? []).includes(EMBED_QUERIES_WRITE_SCOPE)
}

/**
 * The Queries tab reads its query workspace only when the render proxy says
 * the agency lets this dashboard's clients manage their own queries. The header
 * comes from the proxy, never from the end client.
 */
function isEmbedQueryRead(request: FastifyRequest, url: string): boolean {
  if (parseEmbedQueryLimit(request.headers[EMBED_QUERY_LIMIT_HEADER]) === undefined) return false
  return projectRouteRest(url) === 'query-tracking'
}

function enforceEmbedProjectTabs(request: FastifyRequest, configuredTabs: readonly string[] | undefined): void {
  const policy = requestEmbedProjectTabs(request, configuredTabs)
  request.embedSurface = policy !== undefined && readsAsClient(policy.fromEmbedSurface, principalScopes(request) ?? [])
  // `undefined` is the only "nothing to enforce" value now. An empty ARRAY is
  // a real, maximally-narrow restriction (a header that named no tab the
  // install permits) and must fall through to the checks below, where an
  // empty `tabs.includes(...)` never matches and the request is refused
  // rather than waved through as if no allowlist applied.
  if (policy === undefined) return
  if (request.method === 'OPTIONS') return
  const { tabs } = policy

  // In embed mode with a tab allowlist, the public IFRAME is a read surface. The
  // read-only key it carries already blocks writes; refusing them here as well
  // keeps the policy independent of key shape and of future write routes.
  //
  // Only for a request that IS the iframe, though. Keying this on the configured
  // allowlist alone made an install-wide default refuse every write to the
  // instance, including the control plane's own provisioning calls with a full
  // key and no header, so no client could be created on any embed instance that
  // had tabs configured. The header is what identifies the render proxy; nothing
  // else sets it.
  if (policy.fromEmbedSurface && isWriteMethod(request.method) && !isEmbedQueryWrite(request)) {
    throw forbidden('This endpoint is not available in embed mode.')
  }

  // Read scoping still applies to BOTH sources: a dashboard with no per-dashboard
  // allowlist relies on the install default to narrow what its iframe can read,
  // and losing that would widen the surface rather than fix anything.
  if (isWriteMethod(request.method)) return

  const url = request.url.split('?')[0]!
  if (isProjectShellRead(request, url)) return
  if (isEmbedQueryRead(request, url)) return
  if (tabs.includes('overview') && isOverviewRead(projectRouteRest(url))) return
  if (tabs.includes('agent-readiness') && isAgentReadinessRead(request, url)) return

  throw forbidden('This endpoint is not available for the configured embed tabs.')
}

/**
 * Resolve a sign-in cookie to a principal, or return false.
 *
 * Returns false — rather than refusing — when there is no cookie or the cookie
 * is dead, so the caller decides what "not signed in" means for this install.
 * Extending a session re-sends the cookie, which is what keeps somebody working
 * all day from being signed out at hour twelve.
 */
function resolveSignedInPerson(
  app: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  cookie: UserSessionCookieOptions | undefined,
  researchAllowViewers: boolean,
): boolean {
  const sessionId = parseCookieHeader(request.headers.cookie)[USER_SESSION_COOKIE_NAME]
  if (!sessionId) return false

  const resolved = resolveUserSession(app.db, sessionId)
  if (!resolved) return false

  request.principal = {
    kind: 'user',
    id: resolved.user.id,
    name: resolved.user.name,
    scopes: scopesForRole(resolved.user.role, researchAllowViewers),
    projectId: null,
    role: resolved.user.role,
    viaCookie: true,
  }

  if (resolved.renewedExpiresAt) {
    reply.header('set-cookie', serializeUserSessionCookie({
      value: sessionId,
      path: cookie?.path,
      secure: cookieIsSecure(request, cookie?.secure),
    }))
  }

  return true
}

/**
 * The one place a signed-in person's role turns into a yes or a no.
 *
 * A viewer is refused every write method, which is the same gate a read-only
 * API key already goes through — there is no second permission model here, only
 * a second way to arrive at the same scope list. A `readSemantic` route is the
 * ordinary exception. A paid-read marker only reaches the route's own explicit
 * allow-list; it grants nothing by itself.
 */
function applyRoleGates(request: FastifyRequest): void {
  const principal = request.principal
  const role = principal?.kind === 'user' ? principal.role : principal?.delegatedUser?.role
  if (!principal || !role) return

  request.readSemanticGrant = role === UserRoles.viewer && isReadSemanticRoute(request)
  applyScopedWriteGates(request)

  // A transport envelope is a read no matter WHO is asking, so the exemption is
  // separate from `readSemanticGrant` rather than folded into it. Those two
  // pivot on different things and conflating them was a live bug: this gate
  // keys off SCOPES, while readSemanticGrant keys off the viewer ROLE. An
  // admin who grants an OAuth connector `scope=read` correctly ends up with
  // read-only scopes and a non-viewer role, so the gate fired and the grant did
  // not exempt it — the connector was refused at the door for exactly the
  // person who set it up.
  if (
    isReadOnlyKey(principal.scopes)
    && isWriteMethod(request.method)
    && !request.readSemanticGrant
    && !isReadOnlyPreview(request)
    && !isPaidReadRoute(request)
    && !isTransportEnvelopeRoute(request)
  ) {
    throw forbidden(VIEWER_DENIED_MESSAGE)
  }
}

/** An ads grant without a matching declaration still needs the ads route check. */
function restrictedWriteDecision(
  scopes: readonly string[],
  declared: string | undefined,
  operatorOnly: boolean,
  operatorAccess: boolean,
): 'operator-required' | 'declared' | 'check-ads-route' | 'denied' {
  if (operatorOnly && !operatorAccess) return 'operator-required'
  if (declared !== undefined && declared !== '' && scopes.includes(declared)) return 'declared'
  const ads = scopes.some(scope => scope === ADS_WRITE_SCOPE || scope === ADS_APPROVE_SCOPE || scope === ADS_ACTIVATE_SCOPE)
  return ads ? 'check-ads-route' : 'denied'
}

/** Named capabilities never become general write access, on either carrier. */
function applyScopedWriteGates(request: FastifyRequest): void {
  if (!isWriteMethod(request.method) || isTransportEnvelopeRoute(request) || request.readSemanticGrant || isReadOnlyPreview(request)) return
  // A signed-in person on a paid-read route meets that route's own gate
  // instead. Their role scopes are not a credential's narrowed grant: a viewer
  // on an install with viewer research holds `research.run`, and listing it
  // here would refuse them on every OTHER paid read (Aero's prompt route) while
  // the research routes already match it through `writeScope`.
  if (isPaidReadRoute(request) && request.principal?.kind === 'user') return
  const scopes = principalScopes(request) ?? []
  const restricted = restrictedWriteScopes(scopes)
  if (!restricted) return
  const operatorOnly = request.routeOptions.config.operatorOnly === true
  const declared = request.routeOptions.config.writeScope
  const decision = restrictedWriteDecision(restricted, declared || undefined, operatorOnly, request.operatorAccess === true)
  if (decision === 'operator-required') throw operatorAccessRequired()
  if (decision === 'declared') return
  if (decision === 'check-ads-route' && isAdsWriteRoute(request.url.split('?')[0]!)) return
  throw narrowCredentialRefused(restricted, declared, operatorOnly)
}

/**
 * Scopes a route declares only as a carve-out for one kind of key, mapped to
 * the scope every other caller needs. The embedded dashboard's query key
 * passes the query-tracking gate with `embed.queries.write`, but only as a
 * project-scoped key that carries the dashboard's query limit; anyone else
 * needs `measurement-plan.write`, so that is the scope a refusal names.
 */
const CALLER_SCOPE_FOR_CARVE_OUT: Readonly<Record<string, string>> = {
  [EMBED_QUERIES_WRITE_SCOPE]: MEASUREMENT_PLAN_WRITE_SCOPE,
}

/**
 * A credential holding only named grants reached a write those grants do not
 * cover. A route that declares its capability (`config.writeScope`) gets that
 * scope named; for any other route the gate cannot know which scope the
 * handler checks, so it names only what always works, an instance-wide key.
 * On an operator-only route the caller is already a host-approved operator,
 * and a key they create needs the same approval before it works there.
 */
function narrowCredentialRefused(granted: readonly string[], declared: string | undefined, operatorOnly: boolean) {
  const required = declared ? CALLER_SCOPE_FOR_CARVE_OUT[declared] ?? declared : undefined
  const holds = granted.map(scope => `"${scope}"`).join(', ')
  const message = required
    ? `This credential holds only ${holds}, and this operation needs the "${required}" scope.`
    : `This credential holds only ${holds}, which does not cover this operation.`
  const remediation = operatorOnly
    ? `Use a host-approved operator key that holds ${required ? `"${required}" or "*"` : '"*" or the scope this operation needs'}. A new key works here only after the host approves it as an operator key.`
    : required
      ? `Use a key that holds "${required}" or "*": \`canonry key create --name <name> --scope ${required}\`.`
      : 'Use a key that holds "*" (`canonry key create --name <name>` makes one), or one that holds the scope this operation needs.'
  return forbidden(`${message} ${remediation}`, { reason: 'scope-not-granted', grantedScopes: [...granted], requiredScope: required ?? null, remediation })
}

/**
 * Throttle `api_keys.last_used_at` updates to at most once every 5 minutes per
 * key per DB instance so authenticated GET requests do not serialize on a
 * synchronous SQLite write lock on every single HTTP hit.
 */
const LAST_USED_THROTTLE_MS = 5 * 60_000
const lastUsedWrittenByDb = new WeakMap<object, Map<string, number>>()

function shouldWriteLastUsedAt(db: object, keyId: string, existingLastUsedAt: string | null | undefined, nowMs: number): boolean {
  let perDb = lastUsedWrittenByDb.get(db)
  if (!perDb) {
    perDb = new Map<string, number>()
    lastUsedWrittenByDb.set(db, perDb)
  }
  const lastWritten = perDb.get(keyId)
  if (existingLastUsedAt && lastWritten !== undefined && nowMs - lastWritten < LAST_USED_THROTTLE_MS) {
    return false
  }
  perDb.set(keyId, nowMs)
  return true
}

export async function authPlugin(app: FastifyInstance, opts: AuthPluginOptions = {}) {
  app.addHook('onRequest', async (request, reply) => {
    request.authEnforced = true
    if (request.routeOptions.config?.skipInstanceAuth === true) return
    const url = request.url.split('?')[0]!

    const header = request.headers.authorization
    let key: typeof apiKeys.$inferSelect | undefined
    // Tracks the CARRIER, which is what decides whether a browser could have
    // been made to send this request. The older shared dashboard password
    // resolves to a key but arrives in a cookie, and that is the case the
    // origin rule exists for.
    let keyArrivedInCookie = false

    if (header) {
      const parts = header.split(' ')
      if (parts.length !== 2 || parts[0] !== 'Bearer') {
        throw authRequired()
      }

      const token = parts[1]!
      const hash = hashApiKey(token)

      key = app.db
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.keyHash, hash))
        .get()

      if (!key || key.revokedAt) {
        // Not an api key. Before refusing, try it as an OAuth access token:
        // this is the only credential a hosted MCP client can present.
        // An OAuth token is ONLY ever a credential for the MCP transport. It is
        // refused everywhere else, and that confinement is load-bearing: the
        // token is minted for a specific resource URL, so honouring it on the
        // wider REST surface would let a connector approved for one thing act
        // on everything the person can reach. Checked before the token is even
        // looked up, so a non-MCP route cannot be probed with one.
        const granted = isMcpAuthorizationRoute(request)
          ? opts.resolveOAuthToken?.(token) ?? null
          : null
        if (granted) {
          const account = app.db.select().from(users).where(eq(users.id, granted.userId)).get()
          if (!account) throw authInvalid()
          // `offline_access` governs refresh tokens, not API authority.
          const requested = (granted.scope ?? READ_ONLY_SCOPE)
            .split(/\s+/)
            .filter(part => part.length > 0 && part !== 'offline_access')
          const effective = delegatedScopesForRole(account.role, requested, opts.researchAllowViewers)
          request.principal = {
            kind: 'user',
            oauthGrantId: granted.grantId,
            id: account.id,
            name: account.name,
            scopes: effective,
            role: account.role,
            // NOT viaCookie: a bearer is attached deliberately by the client,
            // so no browser can be induced into sending it cross-origin.
            viaCookie: false,
          }
          applyRoleGates(request)
          enforceEmbedProjectTabs(request, opts.embedProjectTabs)
          return
        }
        throw authInvalid()
      }
    } else if (resolveSignedInPerson(app, request, reply, opts.userSessionCookie, opts.researchAllowViewers ?? false)) {
      // Signed in with a named account. Handled entirely inside the helper,
      // which attaches the principal and re-sends the cookie when the session
      // was extended. Nothing below this point applies: an account is not a
      // key, so there is no key row to touch and no key-shaped gate to run.
      applyRoleGates(request)
      assertSameOriginWrite(request)
      enforceEmbedProjectTabs(request, opts.embedProjectTabs)
      return
    } else if (anyUsersExist(app.db)) {
      // This install has accounts, so a request with no API key and no valid
      // session is simply not signed in. The older shared-password session is
      // deliberately NOT consulted here: once there are named accounts, a
      // shared password would hand everyone the authority of the root key and
      // quietly undo the roles that were just set up.
      throw authRequired()
    } else if (opts.resolveSessionApiKeyId && opts.sessionCookieName) {
      const sessionId = parseCookieHeader(request.headers.cookie)[opts.sessionCookieName]
      if (sessionId) {
        const apiKeyId = await opts.resolveSessionApiKeyId(sessionId)
        if (apiKeyId) {
          key = app.db
            .select()
            .from(apiKeys)
            .where(eq(apiKeys.id, apiKeyId))
            .get()
        }
      }

      if (!key || key.revokedAt) {
        throw authRequired()
      }
      keyArrivedInCookie = true
    } else {
      throw authRequired()
    }

    const nowMs = Date.now()
    if (shouldWriteLastUsedAt(app.db, key.id, key.lastUsedAt, nowMs)) {
      app.db
        .update(apiKeys)
        .set({ lastUsedAt: new Date(nowMs).toISOString() })
        .where(eq(apiKeys.id, key.id))
        .run()
    }

    // Attach the resolved key to the request so scope-gated routes can
    // inspect it without re-querying. `key.scopes` is a string[] from the
    // JSON column; the type assertion mirrors what Drizzle returns.
    let scopes = Array.isArray(key.scopes) ? key.scopes : []
    const delegatedUser = key.delegatedUserId
      ? app.db.select().from(users).where(eq(users.id, key.delegatedUserId)).get()
      : undefined
    if (key.delegatedUserId && !delegatedUser) throw authInvalid()
    if (key.delegatedOAuthGrantId) {
      const age = Date.now() - Date.parse(key.createdAt)
      if (!Number.isFinite(age) || age < 0 || age >= MCP_DELEGATED_KEY_MAX_AGE_MS) throw authInvalid()
      const grant = app.db.select().from(oauthGrants).where(eq(oauthGrants.id, key.delegatedOAuthGrantId)).get()
      if (!grant || grant.revokedAt || grant.userId !== key.delegatedUserId) throw authInvalid()
    }
    if (delegatedUser) scopes = delegatedScopesForRole(delegatedUser.role, scopes, opts.researchAllowViewers)
    request.apiKey = { id: key.id, name: key.name, scopes, projectId: key.projectId ?? null }
    request.principal = {
      kind: 'api-key',
      oauthGrantId: key.delegatedOAuthGrantId,
      id: key.id,
      name: key.name,
      scopes,
      projectId: key.projectId ?? null,
      viaCookie: keyArrivedInCookie,
      ...(delegatedUser ? { delegatedUser: { id: delegatedUser.id, name: delegatedUser.name, role: delegatedUser.role } } : {}),
    }
    request.operatorAccess = operatorKeyAllowed(
      opts.operatorApiKeyIds?.includes(key.id) === true, keyArrivedInCookie, Boolean(key.projectId), Boolean(key.delegatedUserId),
    )

    assertSameOriginWrite(request)

    // A project-bound key meets its project boundary before any scope gate.
    if (key.projectId) applyProjectBoundGates(app, request, key.projectId, url)

    applyRoleGates(request)
    applyScopedWriteGates(request)

    // Global read-only gate. A key that opted into read-only (`['read']`)
    // cannot perform any write — keyed off the HTTP method, NOT per-route
    // `requireScope` calls, so a newly added write route is protected
    // automatically. Safe methods (GET/HEAD/OPTIONS) always pass. This runs
    // after the public-route check and does not gate
    // the `last_used_at` write above (infrastructural usage tracking).
    if (
      isReadOnlyKey(scopes) &&
      isWriteMethod(request.method) &&
      !request.readSemanticGrant &&
      !isReadOnlyPreview(request) &&
      !isTransportEnvelopeRoute(request)
    ) {
      throw forbidden('This API key is read-only and cannot perform write operations.')
    }

    enforceEmbedProjectTabs(request, opts.embedProjectTabs)
  })
}

/**
 * The gates only a key bound to one project (`project_id` set) meets. They run
 * before every scope gate because no scope crosses a project boundary: a
 * narrow key told which scope it lacks would get a key that holds it, bound to
 * the same project, and be refused again. NULL project_id (every historical
 * key) skips them and keeps full-instance access.
 *
 * - A route that no project-bound key may use (`config.projectBoundRefusal`)
 *   answers with the refusal its handler gives every such key.
 * - Otherwise the key may only touch THAT project. The project name is the
 *   first `/projects/<name>` path segment (the project-scoped routes are all
 *   mounted there); resolve it and 403 on a mismatch. Routes that address an
 *   entity by id (e.g. `/runs/:id`) are not in the URL; they call
 *   `assertProjectScope()` after loading the entity's project.
 */
function applyProjectBoundGates(app: FastifyInstance, request: FastifyRequest, projectId: string, url: string): void {
  const refusal = request.routeOptions.config.projectBoundRefusal
  if (refusal) throw refusal()
  const match = url.match(/\/projects\/([^/?#]+)/)
  if (!match) return
  const projectName = decodeURIComponent(match[1]!)
  const scoped = app.db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.name, projectName))
    .get()
  if (!scoped || scoped.id !== projectId) throw otherProjectRefused()
}
