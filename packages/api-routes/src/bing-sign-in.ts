import crypto from 'node:crypto'
import { eq, ne } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { projects } from '@canonry/canonry-db'
import {
  AppError,
  BING_OAUTH_COMPLETE_MESSAGE,
  BING_RECONNECT_ELSEWHERE,
  BingApps,
  bingConnectionMadeElsewhere,
  bingOAuthAddressUnknown,
  bingOAuthNotConfigured,
  bingProjectSiteUrl,
  bingSignInFailure,
  bingSignInNeedsSafeAddress,
  bingSignInOutcome,
  builtInBingSignInOff,
  describeError,
  googleAppForSignIn,
  hostOf,
  isBingSignInReturnAddress,
  isRetryableHttpError,
  shellQuote,
  type BingApp,
  type BingOAuthStartResponse,
  type OutcomeReasonCode,
} from '@canonry/canonry-contracts'
import {
  BingApiError,
  BingAuthError,
  bingAuthorizeUrl,
  bingSignInServiceUrl,
  bingSignInAccountKey,
  bingTokenExpiry,
  exchangeBingCode,
  getSites,
  type BingClient,
  type BingOAuthClient,
  type BingSite,
} from '@canonry/canonry-integration-bing'
import { isInstanceAdministrator } from './auth.js'
import type { BingConnectionRecord, BingConnectionStore } from './bing.js'
import { connectionRoute, googleConnectionMethod, oauthStateAttribution, telemetryRead, unverifiedOAuthStateField } from './connection-telemetry.js'
import { verifySignedGoogleOAuthState } from './google-oauth-state.js'
import { madeByAnotherProject, ownsConnectionAlone, resolveProject, writeAuditLog } from './helpers.js'
import { createPkcePair, escapeHtml, PendingOAuthFlows } from './oauth-flow.js'
import { changeSearchSite, isSameSearchSite } from './search-site-change.js'

/** What a host supplies so that people can sign in to Bing. */
export interface BingSignInHost {
  /** The app this instance signs in with. Undefined until its ID and secret are saved. */
  client: () => BingOAuthClient | undefined
  /** Where Bing sends people back to. Undefined when the host does not know its own address. */
  redirectUri?: string
  /** Canonry's sign-in service, which signs people in with Canonry's own Bing app, read-only. Absent when it is turned off. */
  signInService?: string
  /** Where that service sends people back to. Unlike Bing, it accepts `localhost`. */
  oneClickRedirectUri?: string
}

/** The app that asked and the PKCE verifier. The callback uses these, even if Settings changed meanwhile. */
export interface BingSignInContext { app: BingApp; codeVerifier: string }

export interface BingSignInRoutesOptions {
  host?: BingSignInHost
  stateSecret?: string
  routePrefix?: string
  pending: PendingOAuthFlows<'bing', BingSignInContext>
  requireConnectionStore: () => BingConnectionStore
  /** Refuses a caller who may not change a connection that another project made or uses. */
  requireSharedConnectionAuthority: (
    request: FastifyRequest, project: { id: string; canonicalDomain: string }, connection?: BingConnectionRecord,
  ) => void
  onConnected: (domain: string) => void
}

export function createPendingBingSignIns(): PendingOAuthFlows<'bing', BingSignInContext> {
  return new PendingOAuthFlows(['bing'], { name: 'Bing', cookiePrefix: 'canonry_bing_oauth_' })
}

/** Whether a finished sign-in may still be saved. The project, its domain and its connection can all change while Bing answers. */
function bingSignInAction(
  isCurrent: boolean,
  projectKeepsDomain: boolean,
  ownedByAnotherProject: boolean,
  needsAdministrator: boolean,
  instanceAdministrator: boolean,
  accountLacksSite: boolean,
): 'replaced' | 'project-changed' | 'owned-elsewhere' | 'needs-administrator' | 'wrong-account' | 'save' {
  if (!isCurrent) return 'replaced'
  if (!projectKeepsDomain) return 'project-changed'
  if (ownedByAnotherProject) return 'owned-elsewhere'
  if (needsAdministrator && !instanceAdministrator) return 'needs-administrator'
  if (accountLacksSite) return 'wrong-account'
  return 'save'
}

/** Whether the account that signed in cannot read the site the connection already has. Unknown while Bing does not list its sites. */
function bingAccountLacksSite(hasChosenSite: boolean, sitesListed: boolean, siteIsVerified: boolean): boolean {
  return hasChosenSite && sitesListed && !siteIsVerified
}

/**
 * The site a connection reads after a sign-in. A site already chosen stays, and
 * its history with it. Only an administrator gets a site that is not the
 * project's own: a project key must not reach the rest of the account.
 */
function bingSiteChoice(
  hasChosenSite: boolean,
  hasOwnSite: boolean,
  ownSiteIsShared: boolean,
  sitesOnHost: number,
  instanceAdministrator: boolean,
): 'keep' | 'own' | 'only-on-host' | 'none' {
  if (hasChosenSite) return 'keep'
  if (hasOwnSite && (instanceAdministrator || !ownSiteIsShared)) return 'own'
  if (instanceAdministrator && sitesOnHost === 1) return 'only-on-host'
  return 'none'
}

const FAILED = 'Sign-in to Bing failed'
const CONNECTED = 'Connected to Bing'
const NOTHING_CHANGED = 'Nothing changed.'
const startAgain = (project = '<project>') =>
  `${NOTHING_CHANGED} Start the sign-in again. From the CLI: \`canonry bing connect ${project} --sign-in\`.`

const REFUSALS: Record<Exclude<ReturnType<typeof bingSignInAction>, 'wrong-account' | 'save'>, { status: number; reasonCode: OutcomeReasonCode; text: string }> = {
  replaced: {
    status: 400, reasonCode: 'OAUTH_STATE_INVALID',
    text: 'A newer sign-in, an API key or a disconnect replaced this sign-in.',
  },
  'project-changed': {
    status: 400, reasonCode: 'OAUTH_STATE_INVALID',
    text: 'The project was deleted, or its domain changed after this sign-in started.',
  },
  'owned-elsewhere': { status: 403, reasonCode: 'ALREADY_CONNECTED', text: BING_RECONNECT_ELSEWHERE },
  'needs-administrator': {
    status: 403, reasonCode: 'AUTH_DENIED',
    text: 'Another project made or uses this connection, so an administrator of this instance has to sign in.',
  },
}

/** The page a person sees when Bing sends them back. Its text is escaped here; `code` marks become code. */
function signInPage(title: string, paragraphs: readonly string[], tellOpener: boolean): string {
  const body = [...paragraphs, 'You can close this tab.']
    .map(text => `<p>${escapeHtml(text).replace(/`([^`]+)`/g, '<code>$1</code>')}</p>`)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>`
    + `<body style="font-family:system-ui;padding:40px;max-width:600px;margin:0 auto"><h2>${escapeHtml(title)}</h2>${body.join('')}${tellOpener ? TELL_OPENER : ''}</body></html>`
}

/** Tells the dashboard window that opened this one, which then shows the result itself. A tab that somebody opened from a link stays. */
const TELL_OPENER = `<script>if (window.opener && !window.opener.closed) { window.opener.postMessage(${JSON.stringify({ type: BING_OAUTH_COMPLETE_MESSAGE })}, '*'); window.close() }</script>`

/** The account's sites, or null when Bing cannot answer now. Throws when Bing refuses the new sign-in. */
async function listSites(accountKey: string, accessToken: string): Promise<BingSite[] | null> {
  try {
    return await getSites({
      accountKey,
      // Bing gave out this token a moment ago, so there is nothing to renew.
      accessToken: async () => accessToken,
      ended: () => new BingApiError('Bing refused the sign-in that it accepted a moment ago.', 401),
    })
  } catch (err) {
    const passes = err instanceof BingApiError ? err.isThrottle || err.isServerFault : isRetryableHttpError(err)
    if (passes) return null
    throw err
  }
}

/** Signing in to Bing Webmaster Tools: the start, and the public callback that Bing sends the browser to. */
export async function bingSignInRoutes(app: FastifyInstance, opts: BingSignInRoutesOptions) {
  const { pending, stateSecret } = opts
  // Google's routes warn about a missing secret: it is the same one.
  if (stateSecret === undefined) return
  if (stateSecret === '' || stateSecret === 'insecure-default-secret') {
    throw new Error('googleStateSecret must be a non-empty, non-default secret to enable signing in to Bing.')
  }

  /** The client of one Bing app, or undefined when this server does not have it. */
  function bingClient(app: BingApp): BingClient | undefined {
    if (app === BingApps.own) return opts.host?.client()
    const signInService = opts.host?.signInService
    return signInService ? { signInService } : undefined
  }

  const verifyState = (state: unknown) => typeof state === 'string' ? verifySignedGoogleOAuthState(state, stateSecret) : null

  function siteAfterSignIn(
    projectId: string, domain: string, chosen: string | null, verified: readonly BingSite[], instanceAdministrator: boolean,
  ): string | null {
    const ownUrl = bingProjectSiteUrl(domain)
    const own = verified.find(site => ownUrl !== null && bingProjectSiteUrl(site.Url) === ownUrl)
    const ownIsShared = app.db.select({ domain: projects.canonicalDomain }).from(projects)
      .where(ne(projects.id, projectId)).all().some(other => bingProjectSiteUrl(other.domain) === ownUrl)
    const onHost = verified.filter(site => hostOf(site.Url) === hostOf(domain))
    switch (bingSiteChoice(chosen !== null, own !== undefined, ownIsShared, onHost.length, instanceAdministrator)) {
      case 'keep': return chosen
      case 'own': return own!.Url
      case 'only-on-host': return onHost[0]!.Url
      case 'none': return null
    }
  }

  // POST /projects/:name/bing/oauth/connect
  app.post<{ Params: { name: string } }>('/projects/:name/bing/oauth/connect', connectionRoute(app, () => ({ integration: 'bing', action: 'connect' }), async (request, reply, attempt): Promise<BingOAuthStartResponse> => {
    const store = opts.requireConnectionStore()
    const ownClient = opts.host?.client()
    const service = opts.host?.signInService
    const oneClickAddress = opts.host?.oneClickRedirectUri
    // The rule Google's sign-ins follow: the instance's own app always comes first.
    const chosen = googleAppForSignIn(ownClient !== undefined, service !== undefined, oneClickAddress !== undefined && isBingSignInReturnAddress(oneClickAddress))
    if (chosen === 'missing') throw bingOAuthNotConfigured()
    const signInApp = chosen === BingApps.own ? BingApps.own : BingApps.canonry
    // An address the one-click sign-in cannot use is still a one-click attempt.
    const method = googleConnectionMethod(signInApp)
    attempt.update({ method })
    const redirectUri = signInApp === BingApps.own ? opts.host?.redirectUri : oneClickAddress
    if (!redirectUri) throw bingOAuthAddressUnknown()
    if (chosen === 'needs-safe-address') throw bingSignInNeedsSafeAddress()
    const pkce = createPkcePair()

    const project = resolveProject(app.db, request.params.name)
    const existing = store.getConnection(project.canonicalDomain)
    if (existing) attempt.update({ action: 'reauth' })
    // The callback checks both again, but nobody should sign in for nothing.
    if (madeByAnotherProject(app.db, project, existing)) {
      attempt.failed(undefined, 'ALREADY_CONNECTED')
      throw bingConnectionMadeElsewhere()
    }
    opts.requireSharedConnectionAuthority(request, project, existing)

    const authUrl = pending.start(request, reply, {
      project,
      type: 'bing',
      redirectUri,
      callbackPath: `${(opts.routePrefix ?? '/api/v1').replace(/\/$/, '')}/bing/callback`,
      instanceAdministrator: isInstanceAdministrator(request),
      stateSecret,
      authorizeUrl: state => ownClient
        ? bingAuthorizeUrl(ownClient.clientId, redirectUri, state)
        : bingSignInServiceUrl(service!, redirectUri, state, pkce.challenge),
      context: { app: signInApp, codeVerifier: pkce.verifier },
      method,
    })
    attempt.started()
    return { authUrl, redirectUri }
  }))

  // A link scanner's HEAD must not use the code up. Without this route Fastify's
  // own 404 would write the address, and the code in it, to the log.
  app.head('/bing/callback', { config: { skipInstanceAuth: true } }, (_request, reply) => reply.status(405).header('allow', 'GET').send())

  // GET /bing/callback: public, because Bing sends the browser here. The signed
  // state and the pending sign-in it names decide everything, on whichever of
  // the server's hosts the request arrives.
  app.get<{
    Querystring: { code?: string; state?: string; error?: string }
  }>('/bing/callback', { config: { skipInstanceAuth: true }, exposeHeadRoute: false }, connectionRoute(app, (request) => {
    // An invalid or expired state still names its integration, read unverified for telemetry only.
    const state = verifyState(request.query.state)
    if ((state?.type ?? unverifiedOAuthStateField(request.query.state, 'type')) !== 'bing') return undefined
    const { domain } = state ?? {}
    const replaces = typeof domain === 'string' && telemetryRead(() => opts.requireConnectionStore().getConnection(domain), undefined)
    return { integration: 'bing', action: replaces ? 'reauth' : 'connect', ...oauthStateAttribution(state) }
  }, async (request, reply, attempt) => {
    const answer = (status: number, title: string, ...text: string[]) => reply
      .header('cache-control', 'no-store').header('referrer-policy', 'no-referrer')
      .status(status).type('text/html').send(signInPage(title, text, title === CONNECTED))
    const refuse = (status: number, reasonCode: OutcomeReasonCode, ...text: string[]) => {
      attempt.failed(undefined, reasonCode)
      return answer(status, FAILED, ...text)
    }
    /** Only Bing being away or busy is a 502. A code, a client or a sign-in that Bing refuses is not a fault that passes. */
    const bingFailed = (err: unknown, ...text: string[]) => {
      request.log.warn({ err: describeError(err) }, FAILED)
      attempt.failed(err, bingSignInOutcome(err))
      return answer(err instanceof BingAuthError && err.isTemporary ? 502 : 400, FAILED, describeError(err), ...text)
    }

    const { code, state, error } = request.query
    const verified = verifyState(state)
    if (error) {
      pending.abandon(request, reply, verified)
      // Anybody can write this address, so its text stays short and is never shown as a command.
      if (error !== 'access_denied') return refuse(400, 'AUTH_DENIED', `Bing answered: ${String(error).replaceAll('`', '').slice(0, 200)}.`, startAgain())
      attempt.cancelled('OAUTH_CANCELLED')
      return answer(200, 'Sign-in to Bing cancelled', NOTHING_CHANGED)
    }
    if (typeof code !== 'string' || !code || !state) {
      pending.abandon(request, reply, verified)
      return refuse(400, state ? 'VALIDATION' : 'OAUTH_STATE_INVALID', 'The address that Bing sent you to is incomplete.', startAgain())
    }
    const parsed = verified && pending.parse(verified)
    // Consume before the first await, so that a replay cannot use a second code.
    const flow = parsed && pending.take(request, reply, parsed)
    if (!flow) {
      // Reloading the page of a sign-in that worked ends here too, so do not say that it failed.
      const project = parsed ? shellQuote(parsed.projectName) : '<project>'
      attempt.failed(undefined, 'OAUTH_STATE_INVALID')
      return answer(400, 'This sign-in cannot be used', 'It is unknown, has expired, was already used, or was started in another browser.',
        `To see the connection, run \`canonry bing status ${project}\`. To sign in again, run \`canonry bing connect ${project} --sign-in\`.`)
    }

    try {
      const store = opts.requireConnectionStore()
      const { app: signInApp, codeVerifier } = flow.context
      const client = bingClient(signInApp)
      if (!client) return refuse(400, 'UNSUPPORTED', (signInApp === BingApps.own ? bingOAuthNotConfigured() : builtInBingSignInOff()).message)
      const { domain, projectId, redirectUri, instanceAdministrator } = flow
      const name = shellQuote(flow.projectName)
      let tokens: Awaited<ReturnType<typeof exchangeBingCode>>
      try {
        // The address from the signed state: it must be the one that Bing was given at the start.
        tokens = await exchangeBingCode(client, code, redirectUri, codeVerifier)
      } catch (err) {
        // Bing refuses an address that is not exactly the registered one, and names no cause.
        const refused = signInApp === BingApps.own && err instanceof BingAuthError && !err.isTemporary
        return bingFailed(err, ...(refused
          ? [`Make sure that the OAuth client in Bing Webmaster Tools has exactly this Redirect URI: \`${redirectUri}\``]
          : []), ...(bingSignInFailure(err) ? [] : [startAgain(name)]))
      }
      const grantId = crypto.randomUUID()
      let sites: BingSite[] | null
      try {
        sites = await listSites(grantId, tokens.accessToken)
      } catch (err) {
        return bingFailed(err, startAgain(name))
      }

      const project = { id: projectId, canonicalDomain: domain }
      const existing = store.getConnection(domain)
      const chosen = existing?.siteUrl ?? null
      const verifiedSites = (sites ?? []).filter(site => site.IsVerified)
      const action = bingSignInAction(
        pending.isCurrent(flow),
        app.db.select({ domain: projects.canonicalDomain }).from(projects).where(eq(projects.id, projectId)).get()?.domain === domain,
        madeByAnotherProject(app.db, project, existing),
        !ownsConnectionAlone(app.db, project, existing),
        instanceAdministrator,
        bingAccountLacksSite(chosen !== null, sites !== null, verifiedSites.some(site => isSameSearchSite(site.Url, chosen))),
      )
      if (action === 'wrong-account') {
        return refuse(400, 'PROPERTY_NOT_FOUND', `Canonry reads ${chosen}, and this Bing account does not have it as a verified site.`,
          `${NOTHING_CHANGED} Sign in with the account that has the site. To start over with another site, disconnect first. From the CLI: \`canonry bing disconnect ${name}\`.`)
      }
      if (action !== 'save') {
        const { status, reasonCode, text } = REFUSALS[action]
        // The start refuses a project that did not make the connection, so do not send anybody back there.
        return refuse(status, reasonCode, text, action === 'owned-elsewhere' ? NOTHING_CHANGED : startAgain(name))
      }

      const siteUrl = siteAfterSignIn(projectId, domain, chosen, verifiedSites, instanceAdministrator)
      const now = new Date().toISOString()
      try {
        changeSearchSite(app.db, 'bing', domain, chosen, siteUrl, (tx) => {
          writeAuditLog(tx, {
            projectId, actor: 'oauth', action: 'bing.connected', entityType: 'bing_connection', entityId: domain,
          })
          store.upsertConnection({
            domain,
            oauth: {
              grantId,
              accountKey: bingSignInAccountKey(sites ?? [], grantId),
              accessToken: tokens.accessToken,
              refreshToken: tokens.refreshToken,
              tokenExpiresAt: bingTokenExpiry(tokens),
              app: signInApp,
            },
            siteUrl,
            createdByProjectId: projectId,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
          })
        }, 'oauth')
      } catch (err) {
        // The transaction rolls back, and the store keeps the old connection when it cannot write.
        request.log.error({ err: describeError(err) }, FAILED)
        if (err instanceof AppError && err.statusCode === 409) {
          return refuse(409, 'OPERATION_IN_PROGRESS', 'A Bing sync or page inspection of this domain is in progress. Wait until it finishes.', startAgain(name))
        }
        return refuse(500, 'INTERNAL', 'Canonry could not save the sign-in. Make sure that the server can write its config.yaml.', startAgain(name))
      }
      opts.onConnected(domain)

      const howToSelect = `${instanceAdministrator ? '' : 'An administrator of this instance can select a site: '}`
        + `\`canonry bing sites ${name}\` lists the sites, then \`canonry bing set-site ${name} <url>\` selects one.`
      return answer(200, CONNECTED, ...(sites ? [] : ["Bing did not list the account's sites just now."]), siteUrl
        ? `Canonry reads ${siteUrl}.`
        : `No site is selected yet. Make sure that the site is verified in Bing Webmaster Tools. ${howToSelect}`)
    } finally {
      pending.finish(flow)
    }
  }))
}
