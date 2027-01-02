import { createHash } from 'node:crypto'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BING_RECONNECT_ELSEWHERE, bingOAuthStartResponseSchema, bingStatusDtoSchema, RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { apiKeys, auditLog, bingUrlInspections, projects, runs, users } from '@canonry/canonry-db'
import { __resetBingThrottleCooldownForTest, type BingOAuthClient } from '@canonry/canonry-integration-bing'
import { createTestDatabase } from '../../db/test/fixture.js'
import { hashApiKey } from '../src/auth.js'
import { bingRoutes, type BingConnectionRecord, type BingConnectionStore } from '../src/bing.js'
import { buildSignedGoogleOAuthState } from '../src/google-oauth-state.js'
import { apiRoutes, createUserSession, USER_SESSION_COOKIE_NAME } from '../src/index.js'
import type { OutcomeTelemetryEvent } from '../src/outcome-telemetry.js'
import { addLogListener, createFastifyLogger } from '../src/runtime-logger.js'
import { connectionOutcomes } from './outcome-capture.js'

const START = Date.parse('2026-12-01T12:00:00.000Z')
const NOW = new Date(START).toISOString()
const DOMAIN = 'acme.example'
const OWN_SITE = 'https://acme.example/'
const SHOP_SITE = 'https://acme.example/shop/'
const REDIRECT = 'http://canonry.localhost:4100/api/v1/bing/callback'
const STATE_SECRET = 'bing-sign-in-state-secret-32-bytes'
/** Whatever Canonry answers, logs, reports or audits must not contain one of these. */
const SECRETS = ['bing-client-secret', 'bing-code', 'bing-access', 'bing-refresh', 'bing-verification', STATE_SECRET]

interface Site { Url: string; IsVerified: boolean }

const db = createTestDatabase()
const connections = new Map<string, BingConnectionRecord>()
const outcomes: OutcomeTelemetryEvent[] = []
/** Every answer and log line of a test. */
const shown: string[] = []

/** Bing as this instance reaches it, over the real client. */
const bing = {
  client: undefined as BingOAuthClient | undefined,
  redirectUri: undefined as string | undefined,
  /** Canonry's sign-in service, and where it sends people back to. */
  signInService: undefined as string | undefined,
  oneClickRedirectUri: undefined as string | undefined,
  /** Each token request, as the form that was sent. */
  tokenRequests: [] as Array<Record<string, string>>,
  /** The methods of every other request, except the lists of sites. */
  reads: [] as string[],
  token: (_form: Record<string, string>): Response | Promise<Response> => tokens(),
  sites: (): Response => sitesOf([]),
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers })
}

function tokensWith(fields: object): Response {
  return json({ access_token: 'bing-access', token_type: 'bearer', expires_in: 3599, refresh_token: 'bing-refresh', ...fields })
}
const tokens = () => tokensWith({})

function sitesOf(sites: Site[], account = 'one'): Response {
  return json({ d: sites.map(site => ({ ...site, AuthenticationCode: `bing-verification-${account}` })) })
}

const host = {
  bingSignIn: {
    client: () => bing.client,
    get redirectUri() { return bing.redirectUri },
    get signInService() { return bing.signInService },
    get oneClickRedirectUri() { return bing.oneClickRedirectUri },
  },
  bingConnectionStore: {
    getConnection: domain => connections.get(domain),
    getCredential: ({ canonicalDomain }) => {
      const { apiKey, oauth } = connections.get(canonicalDomain) ?? {}
      return oauth ? { accountKey: oauth.accountKey, accessToken: async () => oauth.accessToken, ended: () => new Error('ended') } : apiKey
    },
    upsertConnection: (record) => { connections.set(record.domain, record); return record },
    updateConnection: (domain, patch) => {
      connections.set(domain, { ...connections.get(domain)!, ...patch })
      return connections.get(domain)
    },
    deleteConnection: domain => connections.delete(domain),
  } satisfies BingConnectionStore,
}
const app = Fastify({ loggerInstance: createFastifyLogger({ enabled: false }) })
let session: string
let forgetLogs: () => void

function key(id: string, projectId: string | null) {
  const token = `cnry_${id}_key`
  db.insert(apiKeys).values({
    id, name: id, projectId, scopes: ['*'], keyHash: hashApiKey(token), keyPrefix: token.slice(0, 9), createdAt: NOW,
  }).run()
}
const admin = { authorization: 'Bearer cnry_admin_key' }
const acmeOnly = { authorization: 'Bearer cnry_acme_key' }

function addProject(id: string, canonicalDomain: string) {
  db.insert(projects).values({
    id, name: id, displayName: id, canonicalDomain, country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
  }).run()
}

async function send(request: { method: 'GET' | 'HEAD' | 'POST' | 'DELETE'; url: string; headers?: Record<string, string>; payload?: object }) {
  const answer = await app.inject(request)
  shown.push(answer.body)
  return answer
}

const startSignIn = (headers: Record<string, string>, project = 'acme') =>
  send({ method: 'POST', url: `/api/v1/projects/${project}/bing/oauth/connect`, headers })

/** Start a sign-in and return the state that Bing hands back with its answer. */
async function begin(headers: Record<string, string>, project = 'acme'): Promise<string> {
  const answer = await startSignIn(headers, project)
  expect(answer.statusCode).toBe(200)
  return new URL(bingOAuthStartResponseSchema.parse(answer.json()).authUrl).searchParams.get('state')!
}

/** The browser arrives from Bing, with no key and no session. */
async function comeBack(query: Record<string, string>, headers: Record<string, string> = { host: 'canonry.localhost:4100' }) {
  const answer = await send({ method: 'GET', url: `/api/v1/bing/callback?${new URLSearchParams(query)}`, headers })
  const text = answer.body.replace(/<\/?(?:p|h2|code|title|body|head|html)\b[^>]*>/g, ' ')
    .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/ +/g, ' ')
  return { status: answer.statusCode, headers: answer.headers, html: answer.body, text }
}

const UNKNOWN = 'This sign-in cannot be used It is unknown, has expired, was already used, or was started in another browser.'

beforeAll(async () => {
  key('admin', null)
  db.insert(users).values({ id: 'ada', name: 'ada', nameKey: 'ada', role: 'admin', passwordHash: 'unused', createdAt: NOW }).run()
  await app.register(apiRoutes, {
    db,
    skipAuth: false,
    googleStateSecret: STATE_SECRET,
    onOutcome: event => { outcomes.push(event) },
    getGoogleAuthConfig: () => ({ clientId: 'google-client-id', clientSecret: 'google-client-secret' }),
    googleConnectionStore: {
      listConnections: () => [], getConnection: () => undefined, upsertConnection: record => record,
      updateConnection: () => undefined, deleteConnection: () => false,
    },
    ...host,
  })
  await app.ready()
})

afterAll(async () => {
  await app.close()
  db.$client.close()
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START })
  __resetBingThrottleCooldownForTest()
  db.delete(auditLog).run()
  db.delete(projects).run()
  addProject('acme', DOMAIN)
  db.delete(apiKeys).where(eq(apiKeys.id, 'acme')).run()
  key('acme', 'acme')
  session = createUserSession(db, 'ada')
  connections.clear()
  outcomes.length = 0
  shown.length = 0
  forgetLogs = addLogListener(entry => { shown.push(JSON.stringify(entry)) })
  Object.assign(bing, {
    client: { clientId: 'bing-client-id', clientSecret: 'bing-client-secret' },
    redirectUri: REDIRECT,
    signInService: undefined,
    oneClickRedirectUri: undefined,
    tokenRequests: [],
    reads: [],
    token: tokens,
    sites: () => sitesOf([{ Url: OWN_SITE, IsVerified: true }]),
  })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (['https://www.bing.com/webmasters/oauth/token', 'https://connect.canonry.ai/bing/token'].includes(String(input))) {
      const form = Object.fromEntries(new URLSearchParams(String(init?.body)))
      bing.tokenRequests.push(form)
      return bing.token(form)
    }
    // The key is in the address and the token in a header, never both.
    const url = new URL(String(input))
    const [, method] = /^https:\/\/ssl\.bing\.com\/webmaster\/api\.svc\/json\/(\w+)$/.exec(url.origin + url.pathname) ?? []
    const apiKey = url.searchParams.get('apikey')
    expect([apiKey, new Headers(init?.headers).get('authorization')]).toEqual(apiKey ? ['bing-api-key', null] : [null, 'Bearer bing-access'])
    if (method === 'GetUserSites') return bing.sites()
    bing.reads.push(method!)
    return json({ d: method === 'GetUrlInfo' ? { HttpStatus: 200, DocumentSize: 1 } : [] })
  })
})

afterEach(() => {
  forgetLogs()
  vi.restoreAllMocks()
  vi.useRealTimers()
  const kept = [...shown, JSON.stringify(outcomes), JSON.stringify(db.select().from(auditLog).all())].join('\n')
  expect(SECRETS.filter(secret => kept.includes(secret))).toEqual([])
})

describe('signing in to Bing', () => {
  it('saves one sign-in per start, on whichever host the browser comes back to', async () => {
    const started = await startSignIn(admin)
    expect(started.statusCode).toBe(200)
    expect(started.headers['cache-control']).toBe('no-store')
    // A CLI or an agent has no browser to bind the sign-in to.
    expect(started.headers['set-cookie']).toBeUndefined()
    const { authUrl, redirectUri } = bingOAuthStartResponseSchema.parse(started.json())
    expect(redirectUri).toBe(REDIRECT)
    const address = new URL(authUrl)
    expect(address.origin + address.pathname).toBe('https://www.bing.com/webmasters/oauth/authorize')
    const { state, ...rest } = Object.fromEntries(address.searchParams)
    expect(rest).toEqual({ response_type: 'code', client_id: 'bing-client-id', redirect_uri: REDIRECT, scope: 'webmaster.manage' })

    // Safari before macOS 26 cannot open canonry.localhost, so a person can
    // change it to localhost. Bing still has to get the address it was given.
    // A second browser with the same address arrives while Bing answers the first.
    // Before it, a link scanner asks for the page's headers.
    const scanned = await send({ method: 'HEAD', url: `/api/v1/bing/callback?${new URLSearchParams({ code: 'bing-code-1', state: state! })}` })
    expect(scanned.statusCode).toBe(405)
    let raced: Awaited<ReturnType<typeof comeBack>> | undefined
    bing.token = async () => {
      raced = await comeBack({ code: 'bing-code-stolen', state: state! })
      return tokens()
    }
    const saved = await comeBack({ code: 'bing-code-1', state: state! }, { host: 'localhost:4100' })
    expect(saved).toMatchObject({ status: 200, text: expect.stringContaining(`Connected to Bing Canonry reads ${OWN_SITE}. You can close this tab.`) })
    expect(saved.headers).toMatchObject({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
    expect(raced).toMatchObject({ status: 400, text: expect.stringContaining(UNKNOWN) })
    expect(bing.tokenRequests).toEqual([{
      grant_type: 'authorization_code', code: 'bing-code-1', redirect_uri: REDIRECT, client_id: 'bing-client-id', client_secret: 'bing-client-secret',
    }])
    const first = connections.get(DOMAIN)
    expect(first).toEqual({
      domain: DOMAIN, siteUrl: OWN_SITE, createdByProjectId: 'acme', createdAt: NOW, updatedAt: NOW,
      oauth: {
        grantId: expect.any(String), accountKey: expect.any(String), accessToken: 'bing-access', refreshToken: 'bing-refresh',
        tokenExpiresAt: '2026-12-01T12:59:59.000Z', app: 'own',
      },
    })
    // The code that names the account also verifies its sites, so only a digest of it is kept.
    expect(JSON.stringify(first)).not.toContain('bing-verification')
    // Somebody reloads the page that said so.
    const reloaded = await comeBack({ code: 'bing-code-1', state: state! })
    expect(reloaded).toMatchObject({
      status: 400,
      text: expect.stringContaining(`${UNKNOWN} To see the connection, run canonry bing status acme . To sign in again, run canonry bing connect acme --sign-in .`),
    })
    expect(reloaded.text).not.toMatch(/failed|nothing changed/i)
    const status = await send({ method: 'GET', url: '/api/v1/projects/acme/bing/status', headers: acmeOnly })
    expect(bingStatusDtoSchema.parse(status.json())).toMatchObject({ connected: true, siteUrl: OWN_SITE, authMethod: 'oauth' })
    expect(db.select().from(auditLog).all()).toMatchObject([{ projectId: 'acme', actor: 'oauth', action: 'bing.connected', entityId: DOMAIN }])

    // Every way a start can be used up, refused or outdated. An answer without a code uses it up as well.
    bing.token = tokens
    const spent = [state!]
    const replay = async () => {
      expect(await comeBack({ code: 'bing-code-late', state: spent.at(-1)! })).toMatchObject({ status: 400, text: expect.stringContaining(UNKNOWN) })
    }
    spent.push(await begin(admin))
    expect(await comeBack({ error: 'access_denied', state: spent.at(-1)! })).toMatchObject({ status: 200, text: expect.stringContaining('Sign-in to Bing cancelled Nothing changed.') })
    await replay()
    spent.push(await begin(admin))
    // Anybody can write this address. Its text must not become part of the page, look like a command or fill the page.
    const odd = await comeBack({ error: `<img src=x>\`rm -rf\`${'x'.repeat(300)}`, state: spent.at(-1)! })
    expect(odd).toMatchObject({ status: 400, text: expect.stringContaining(`Bing answered: <img src=x>rm -rf${'x'.repeat(200 - 17)}. Nothing changed.`) })
    expect(odd.html).not.toContain('<img')
    spent.push(await begin(admin))
    expect(await comeBack({ state: spent.at(-1)! })).toMatchObject({ status: 400, text: expect.stringContaining('The address that Bing sent you to is incomplete.') })
    await replay()
    spent.push(await begin(admin))
    const google = await send({ method: 'POST', url: '/api/v1/projects/acme/google/connect', headers: admin, payload: { type: 'gsc' } })
    const googleState = new URL(google.json<{ authUrl: string }>().authUrl).searchParams.get('state')!
    const newest = await begin(admin)
    const fields = JSON.parse((JSON.parse(Buffer.from(newest, 'base64url').toString()) as { payload: string }).payload) as Record<string, unknown>
    const forged = buildSignedGoogleOAuthState(fields, 'another-secret')
    for (const unusable of [...spent, googleState, forged, 'not-a-state']) {
      expect(await comeBack({ code: 'bing-code-late', state: unusable })).toMatchObject({ status: 400, text: expect.stringContaining(UNKNOWN) })
    }
    const atGoogle = await send({ method: 'GET', url: `/api/v1/google/callback?code=late&state=${newest}` })
    expect(atGoogle.statusCode).toBe(400)
    expect(bing.tokenRequests).toHaveLength(1)
    expect(connections.get(DOMAIN)).toBe(first)

    // None of that used up the newest start. An account keeps its name from one sign-in to the next.
    // Bing's tokens last an hour, also when it does not say so, or says something that is no date.
    bing.token = () => tokensWith({ expires_in: 1e15 })
    expect((await comeBack({ code: 'bing-code-2', state: newest })).status).toBe(200)
    const second = connections.get(DOMAIN)
    expect(second?.oauth?.tokenExpiresAt).toBe(first?.oauth?.tokenExpiresAt)
    expect(second?.oauth?.grantId).not.toBe(first?.oauth?.grantId)
    expect(second?.oauth?.accountKey).toBe(first?.oauth?.accountKey)
    bing.token = () => tokensWith({ expires_in: undefined })
    bing.sites = () => sitesOf([{ Url: OWN_SITE, IsVerified: true }], 'two')
    expect((await comeBack({ code: 'bing-code-3', state: await begin(admin) })).status).toBe(200)
    const third = connections.get(DOMAIN)
    expect(third?.oauth?.tokenExpiresAt).toBe(first?.oauth?.tokenExpiresAt)
    expect(third?.oauth?.accountKey).not.toBe(first?.oauth?.accountKey)

    // A start lives 15 minutes.
    const late = await begin(admin)
    vi.setSystemTime(START + 15 * 60_000 + 1)
    expect(await comeBack({ code: 'bing-code-4', state: late })).toMatchObject({ status: 400, text: expect.stringContaining(UNKNOWN) })
    expect(connections.get(DOMAIN)).toBe(third)

    // The log knows the callback, so what `afterEach` looks for would be there.
    expect(shown.join('\n')).toContain('"route":"/api/v1/bing/callback"')
    const reported = connectionOutcomes(outcomes).filter(outcome => outcome.integration === 'bing')
      .map(({ action, status, reasonCode }) => [action, status, reasonCode].filter(Boolean).join(' '))
    const refused = 'reauth failed OAUTH_STATE_INVALID'
    expect(reported).toEqual([
      'connect started', 'connect failed OAUTH_STATE_INVALID', 'connect succeeded', refused,
      'reauth started', 'reauth cancelled OAUTH_CANCELLED', refused, 'reauth started', 'reauth failed AUTH_DENIED',
      'reauth started', 'reauth failed VALIDATION', refused, 'reauth started', 'reauth started',
      ...Array.from({ length: spent.length }, () => refused), refused.replace('reauth', 'connect'),
      'reauth succeeded', 'reauth started', 'reauth succeeded', 'reauth started', 'connect failed OAUTH_STATE_INVALID',
    ])
  })

  const REPLACED = 'A newer sign-in, an API key or a disconnect replaced this sign-in. Nothing changed.'
  const withKey: BingConnectionRecord = { domain: DOMAIN, apiKey: 'bing-api-key', siteUrl: null, createdByProjectId: 'acme', createdAt: NOW, updatedAt: NOW }
  const rival: BingConnectionRecord = { ...withKey, apiKey: 'rival', createdByProjectId: 'rival' }
  const connectKey = (headers: typeof admin) =>
    send({ method: 'POST', url: '/api/v1/projects/acme/bing/connect', headers, payload: { apiKey: 'bing-api-key' } })
  const disconnect = (headers: typeof admin) => send({ method: 'DELETE', url: '/api/v1/projects/acme/bing/disconnect', headers })

  it.each<{ during: string; by?: typeof admin; before?: BingConnectionRecord; change: () => unknown; status: number; reason?: string; text: string; after: unknown }>([
    {
      during: 'a disconnect', before: withKey, status: 400, text: REPLACED, after: undefined,
      change: () => disconnect(admin),
    },
    { during: 'a connect with an API key', status: 400, text: REPLACED, after: withKey, change: () => connectKey(admin) },
    { during: 'a connect with the API key it has', before: withKey, status: 400, text: REPLACED, after: withKey, change: () => connectKey(admin) },
    { during: 'a newer sign-in', status: 400, text: REPLACED, after: undefined, change: () => begin(admin) },
    {
      during: 'a new domain for the project', status: 400, text: 'its domain changed after this sign-in started. Nothing changed.', after: undefined,
      change: () => db.update(projects).set({ canonicalDomain: 'moved.example' }).run(),
    },
    {
      during: "another project's connection", status: 403, after: rival,
      text: `${BING_RECONNECT_ELSEWHERE} Nothing changed. You can close this tab.`,
      change: () => { addProject('rival', DOMAIN); connections.set(DOMAIN, rival) },
    },
    {
      during: "a deleted project's connection appeared", by: acmeOnly, status: 403, after: rival,
      text: 'Another project made or uses this connection, so an administrator of this instance has to sign in. Nothing changed.',
      change: () => connections.set(DOMAIN, rival),
    },
    {
      during: 'a second project on the domain', by: acmeOnly, status: 403, text: 'an administrator of this instance has to sign in. Nothing changed.', after: undefined,
      change: () => addProject('second', DOMAIN),
    },
    {
      // The site changes, and the rows of a running sync would land in the new site's tables.
      during: 'a sync of the project started', before: withKey, status: 409, reason: 'OPERATION_IN_PROGRESS', after: withKey,
      text: 'A Bing sync or page inspection of this domain is in progress. Wait until it finishes. Nothing changed. Start the sign-in again.',
      change: () => db.insert(runs).values({ id: 'sync', projectId: 'acme', kind: RunKinds['bing-sync'], status: RunStatuses.running, trigger: RunTriggers.manual, createdAt: NOW }).run(),
    },
    {
      during: 'config.yaml became read-only', before: withKey, status: 500, reason: 'INTERNAL', after: withKey,
      text: 'Canonry could not save the sign-in. Make sure that the server can write its config.yaml. Nothing changed. Start the sign-in again.',
      change: () => vi.spyOn(host.bingConnectionStore, 'upsertConnection').mockImplementation(() => { throw new Error("EACCES: open '/srv/config.yaml'") }),
    },
    {
      during: "a second project on the domain, for an administrator's sign-in,", status: 200, text: 'Connected to Bing', after: { siteUrl: OWN_SITE, oauth: { accessToken: 'bing-access' } },
      change: () => addProject('second', DOMAIN),
    },
  ])('answers $status after $during while Bing answered', async ({ by = admin, before, change, status, reason, text, after }) => {
    if (before) connections.set(DOMAIN, before)
    const state = await begin(by)
    bing.token = async () => {
      await change()
      return tokens()
    }
    const answer = await comeBack({ code: 'bing-code-1', state })
    expect(answer).toMatchObject({ status, text: expect.stringContaining(text) })
    expect(answer.text).not.toContain('/srv/')
    if (reason) expect(connectionOutcomes(outcomes).at(-1)).toMatchObject({ status: 'failed', reasonCode: reason })
    if (after === undefined) expect(connections.get(DOMAIN)).toBeUndefined()
    else expect(connections.get(DOMAIN)).toMatchObject(after)
    expect(db.select().from(auditLog).where(eq(auditLog.actor, 'oauth')).all()).toHaveLength(status === 200 ? 1 : 0)
  })

  it.each<{ selects: string; by: typeof admin; chosen?: string; sites: Site[]; shares?: string; siteUrl: string | null; text: string }>([
    {
      selects: "the project's own site for a project key", by: acmeOnly, siteUrl: OWN_SITE, text: `Canonry reads ${OWN_SITE}.`,
      sites: [{ Url: SHOP_SITE, IsVerified: true }, { Url: OWN_SITE, IsVerified: true }],
    },
    {
      selects: 'no site for a project key when another project has the same one', by: acmeOnly, shares: 'https://acme.example', siteUrl: null,
      sites: [{ Url: OWN_SITE, IsVerified: true }], text: 'No site is selected yet.',
    },
    {
      selects: 'the only verified site on the host for an administrator', by: admin, siteUrl: SHOP_SITE, text: `Canonry reads ${SHOP_SITE}.`,
      sites: [{ Url: 'https://other.example/', IsVerified: true }, { Url: OWN_SITE, IsVerified: false }, { Url: SHOP_SITE, IsVerified: true }],
    },
    {
      selects: 'no site for a project key that has none of its own', by: acmeOnly, siteUrl: null,
      sites: [{ Url: OWN_SITE, IsVerified: false }, { Url: SHOP_SITE, IsVerified: true }], text: 'An administrator of this instance can select a site: canonry bing sites acme lists the sites',
    },
    {
      selects: "the site that was already chosen, before the project's own", by: admin, chosen: SHOP_SITE, siteUrl: SHOP_SITE,
      sites: [{ Url: OWN_SITE, IsVerified: true }, { Url: 'https://ACME.example/shop/', IsVerified: true }], text: `Canonry reads ${SHOP_SITE}.`,
    },
  ])('selects $selects', async ({ by, chosen, sites, shares, siteUrl, text }) => {
    if (chosen) connections.set(DOMAIN, { ...withKey, siteUrl: chosen, createdAt: '2026-11-01T00:00:00.000Z' })
    if (shares) addProject('second', shares)
    bing.sites = () => sitesOf(sites)
    const saved = await comeBack({ code: 'bing-code-1', state: await begin(by) })
    expect(saved).toMatchObject({ status: 200, text: expect.stringContaining(text) })
    // Signing in replaces the key, and says so in one record.
    expect(connections.get(DOMAIN)).toEqual({
      domain: DOMAIN, siteUrl, createdByProjectId: 'acme', createdAt: chosen ? '2026-11-01T00:00:00.000Z' : NOW, updatedAt: NOW,
      oauth: expect.objectContaining({ accessToken: 'bing-access' }),
    })
  })

  it.each<{ when: string; chosen?: string; token?: () => Response; sites?: () => Response; status: number; text: string; not?: string; saved?: boolean }>([
    {
      when: 'Bing is too busy to list the sites', status: 200, saved: true, text: "Bing did not list the account's sites just now. No site is selected yet.",
      sites: () => json({ ErrorCode: 4 }, 400, { 'retry-after': '0' }),
    },
    {
      when: 'Bing refuses the new token', status: 400, text: 'Bing refused the sign-in that it accepted a moment ago. Nothing changed.', not: 'Redirect URI',
      sites: () => json({ ErrorCode: 18, Message: 'ERROR!!! InvalidToken' }, 400),
    },
    {
      when: 'the account does not have the site in use', status: 400, chosen: SHOP_SITE, not: 'Redirect URI',
      text: `Canonry reads ${SHOP_SITE}, and this Bing account does not have it as a verified site. Nothing changed. Sign in with the account that has the site. `
        + 'To start over with another site, disconnect first. From the CLI: canonry bing disconnect acme .',
      sites: () => sitesOf([{ Url: OWN_SITE, IsVerified: true }, { Url: SHOP_SITE, IsVerified: false }]),
    },
    {
      when: 'Bing sends no refresh token', status: 502, text: 'without a refresh token Nothing changed. Start the sign-in again.',
      token: () => tokensWith({ refresh_token: undefined }),
    },
    {
      when: 'the address or the code does not match', status: 400, text: `exactly this Redirect URI: ${REDIRECT} Nothing changed.`,
      token: () => json({ error: 'invalid_grant', error_description: 'bing-code-1 is not for bing-client-secret' }, 400),
    },
    {
      when: "the instance's client is wrong", status: 400, text: "Bing refused this instance's OAuth client.", not: 'Start the sign-in again',
      token: () => json({ error: 'invalid_client' }, 400),
    },
    {
      when: 'Bing cannot be reached', status: 502, not: 'Redirect URI',
      text: 'fetch failed Nothing changed. Start the sign-in again. From the CLI: canonry bing connect acme --sign-in',
      token: () => { throw new TypeError('fetch failed') },
    },
  ])('keeps a working API key unless Bing accepts the sign-in: $when', async ({ chosen, token, sites, status, text, not, saved }) => {
    const before = chosen ? { ...withKey, siteUrl: chosen } : withKey
    connections.set(DOMAIN, before)
    const state = await begin(admin)
    if (token) bing.token = token
    if (sites) bing.sites = sites
    const answer = await comeBack({ code: 'bing-code-1', state })
    expect(answer).toMatchObject({ status, text: expect.stringContaining(text) })
    if (not) expect(answer.text).not.toContain(not)
    // The code works once, so nothing asks Bing for tokens a second time.
    expect(bing.tokenRequests).toHaveLength(1)
    if (!saved) expect(connections.get(DOMAIN)).toBe(before)
    else {
      const { apiKey, siteUrl, oauth } = connections.get(DOMAIN)!
      expect({ apiKey, siteUrl }).toEqual({ apiKey: undefined, siteUrl: null })
      // Nothing names the account yet, so this sign-in shares its limits with no other.
      expect(oauth?.accountKey).toBe(oauth?.grantId)
      // Not knowing the account's sites is no reason to doubt the chosen one.
      connections.set(DOMAIN, { ...withKey, siteUrl: SHOP_SITE })
      expect(await comeBack({ code: 'bing-code-2', state: await begin(admin) }))
        .toMatchObject({ status: 200, text: expect.stringContaining(`just now. Canonry reads ${SHOP_SITE}.`) })
    }
  })

  it("signs in with Canonry's own read-only app when the instance has none, and refuses to submit", async () => {
    const localhost = 'http://localhost:4100/api/v1/bing/callback'
    Object.assign(bing, { client: undefined, signInService: 'https://connect.canonry.ai', oneClickRedirectUri: 'http://seo.example:4100/api/v1/bing/callback' })
    const unsafe = await startSignIn(admin)
    expect(unsafe.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: expect.stringContaining('needs a safe address') } })

    bing.oneClickRedirectUri = localhost
    const started = bingOAuthStartResponseSchema.parse((await startSignIn(admin)).json())
    expect(started.redirectUri).toBe(localhost)
    const address = new URL(started.authUrl)
    expect(address.origin + address.pathname).toBe('https://connect.canonry.ai/bing/start')
    const { state, code_challenge: challenge, ...rest } = Object.fromEntries(address.searchParams)
    expect(rest).toEqual({ return_to: localhost, code_challenge_method: 'S256' })

    // Saving an own client meanwhile does not change the sign-in under way.
    bing.client = { clientId: 'bing-client-id', clientSecret: 'bing-client-secret' }
    const saved = await comeBack({ code: 'bing-code-1', state: state! })
    expect(saved).toMatchObject({ status: 200, html: expect.stringContaining('canonry:bing-oauth-complete') })
    const [{ code_verifier: verifier, ...request }] = bing.tokenRequests as [Record<string, string>]
    expect(request).toEqual({ grant_type: 'authorization_code', code: 'bing-code-1', redirect_uri: localhost })
    expect(createHash('sha256').update(verifier!).digest('base64url')).toBe(challenge)
    expect(connections.get(DOMAIN)?.oauth?.app).toBe('canonry')
    expect(connectionOutcomes(outcomes).at(-1)).toMatchObject({ method: 'one_click' })

    const status = await send({ method: 'GET', url: '/api/v1/projects/acme/bing/status', headers: admin })
    expect(bingStatusDtoSchema.parse(status.json())).toMatchObject({ connected: true, siteUrl: OWN_SITE, authMethod: 'oauth', bingApp: 'canonry' })
    for (const [path, payload] of [['request-indexing', { urls: [OWN_SITE] }], ['sitemaps', { sitemapUrl: `${OWN_SITE}sitemap.xml` }]] as const) {
      const refused = await send({ method: 'POST', url: `/api/v1/projects/acme/bing/${path}`, headers: admin, payload })
      expect(refused.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { reason: 'bing-own-access-needed' } } })
    }
    expect(bing.reads).toEqual([])

    // The instance's own client is used from the next sign-in on.
    expect(new URL((await startSignIn(admin)).json<{ authUrl: string }>().authUrl).origin).toBe('https://www.bing.com')
  })

  it('refuses a start that cannot end in a connection, before anybody signs in', async () => {
    const refusal = async (headers: typeof admin) => {
      const answer = await startSignIn(headers)
      return { status: answer.statusCode, ...answer.json<{ error: { code: string; message: string; details?: { reason?: string } } }>().error }
    }
    addProject('rival', DOMAIN)
    connections.set(DOMAIN, rival)
    expect(await refusal(admin)).toMatchObject({
      status: 400, code: 'VALIDATION_ERROR', message: BING_RECONNECT_ELSEWHERE,
      details: { reason: 'bing-connection-made-elsewhere', remediation: BING_RECONNECT_ELSEWHERE },
    })
    connections.clear()
    expect(await refusal(acmeOnly)).toMatchObject({ status: 403, code: 'FORBIDDEN' })
    const state = await begin(admin)

    bing.redirectUri = undefined
    expect(await refusal(admin)).toMatchObject({
      status: 400, details: { reason: 'bing-oauth-not-configured' }, message: expect.stringContaining('Set `publicUrl` in config.yaml'),
    })
    bing.client = undefined
    expect(await refusal(admin)).toMatchObject({
      status: 400, details: { reason: 'bing-oauth-not-configured' }, message: expect.stringContaining('`canonry settings bing --client-id <id> --client-secret <secret>`'),
    })
    // Somebody was signing in when the client went. Whoever has no sign-in learns nothing about the instance.
    expect(await comeBack({ code: 'bing-code-1', state: 'not-a-state' })).toMatchObject({ status: 400, text: expect.stringContaining(UNKNOWN) })
    expect(await comeBack({ code: 'bing-code-1', state })).toMatchObject({ status: 400, text: expect.stringContaining('Signing in to Bing is not set up on this instance.') })
    expect(bing.tokenRequests).toEqual([])
    expect(connections.size).toBe(0)
  })

  it('lets only an administrator take over what a deleted or moved project left', async () => {
    const changes: Record<string, (headers: typeof admin) => Promise<{ statusCode: number }>> = {
      connect: connectKey,
      'sign in': startSignIn,
      select: headers => send({ method: 'POST', url: '/api/v1/projects/acme/bing/set-site', headers, payload: { siteUrl: SHOP_SITE } }),
      disconnect,
    }
    // The stored key again: only the owner changes, and that has to be saved too.
    const left: BingConnectionRecord = { ...withKey, siteUrl: OWN_SITE, createdByProjectId: 'maker' }
    const answers = async (headers: typeof admin) => {
      const codes: Record<string, number> = {}
      for (const [change, run] of Object.entries(changes)) {
        connections.set(DOMAIN, left)
        codes[change] = (await run(headers)).statusCode
        if (codes[change] >= 400) expect(connections.get(DOMAIN), change).toBe(left)
      }
      return codes
    }
    for (const leave of [
      () => db.delete(projects).where(eq(projects.id, 'maker')).run(),
      () => db.update(projects).set({ canonicalDomain: 'moved.example' }).where(eq(projects.id, 'maker')).run(),
    ]) {
      addProject('maker', DOMAIN)
      expect(await answers(admin)).toEqual({ connect: 400, 'sign in': 400, select: 400, disconnect: 400 })
      leave()
      expect(await answers(acmeOnly)).toEqual({ connect: 403, 'sign in': 403, select: 403, disconnect: 403 })
      expect(await answers(admin)).toEqual({ connect: 200, 'sign in': 200, select: 200, disconnect: 204 })

      for (const takeOver of [connectKey, async () => comeBack({ code: 'bing-code-1', state: await begin(admin) })]) {
        connections.set(DOMAIN, left)
        await takeOver(admin)
        expect(connections.get(DOMAIN)).toMatchObject({ siteUrl: OWN_SITE, createdByProjectId: 'acme' })
        // It is the project's own now.
        expect((await startSignIn(acmeOnly)).statusCode).toBe(200)
      }
      db.delete(projects).where(eq(projects.id, 'maker')).run()
    }
  })

  it('keeps the history of a site whichever way it connects, and brings it back after a disconnect', async () => {
    const history = () => db.select({ url: bingUrlInspections.url }).from(bingUrlInspections).all().map(row => row.url)
    const moves = () => db.select().from(auditLog).where(eq(auditLog.action, 'bing.history-moved')).all().map(row => row.actor)
    const inspect = async (page: string) => {
      const url = OWN_SITE + page
      expect((await send({ method: 'POST', url: '/api/v1/projects/acme/bing/inspect-url', headers: admin, payload: { url } })).statusCode).toBe(200)
      return url
    }
    const signIn = async () => expect((await comeBack({ code: 'bing-code-1', state: await begin(admin) })).status).toBe(200)

    connections.set(DOMAIN, { ...withKey, siteUrl: OWN_SITE })
    const first = await inspect('a')
    // The site stays, so a sync that runs meanwhile is in nobody's way.
    db.insert(runs).values({ id: 'sync', projectId: 'acme', kind: RunKinds['bing-sync'], status: RunStatuses.running, trigger: RunTriggers.manual, createdAt: NOW }).run()
    await signIn()
    db.delete(runs).where(eq(runs.id, 'sync')).run()
    // What the other account read must not grade this one's pages, so the crawl issues are read again.
    const second = await inspect('b')
    expect(bing.reads).toEqual(['GetUrlInfo', 'GetCrawlIssues', 'GetUrlInfo', 'GetCrawlIssues'])
    expect((await connectKey(admin)).statusCode).toBe(200)
    expect(history()).toEqual([first, second])
    expect(moves()).toEqual([])

    expect((await disconnect(admin)).statusCode).toBe(204)
    expect(history()).toEqual([])
    await signIn()
    expect(connections.get(DOMAIN)?.siteUrl).toBe(OWN_SITE)
    expect(history()).toEqual([first, second])
    expect(moves()).toEqual(['api-key:admin', 'oauth'])
  })

  it('does not sign a state without a secret of its own', async () => {
    const withSecret = (oauthStateSecret?: string) => {
      const other = Fastify()
      other.decorate('db', db)
      other.register(bingRoutes, { ...host, oauthStateSecret })
      return other
    }
    for (const secret of ['', 'insecure-default-secret']) {
      await expect(withSecret(secret).ready()).rejects.toThrow('must be a non-empty, non-default secret')
    }
    const unsigned = withSecret()
    const answers = [
      await unsigned.inject({ method: 'POST', url: '/projects/acme/bing/oauth/connect' }),
      await unsigned.inject({ method: 'GET', url: '/bing/callback' }),
    ]
    expect(answers.map(answer => answer.statusCode)).toEqual([404, 404])
    await unsigned.close()
  })

  it("binds a dashboard's sign-in to its browser", async () => {
    const dashboard = { cookie: `${USER_SESSION_COOKIE_NAME}=${session}`, host: 'canonry.localhost:4100', origin: 'http://canonry.localhost:4100' }
    const started = await startSignIn(dashboard)
    const setCookie = String(started.headers['set-cookie'])
    expect(setCookie).toMatch(/^canonry_bing_oauth_[\w-]+=[\w-]+; Path=\/api\/v1\/bing\/callback; HttpOnly; SameSite=Lax; Max-Age=900$/)
    const state = new URL(started.json<{ authUrl: string }>().authUrl).searchParams.get('state')!

    // Somebody else with the address cannot finish the sign-in, nor use it up.
    expect(await comeBack({ code: 'bing-code-1', state })).toMatchObject({ status: 400, text: expect.stringContaining(UNKNOWN) })
    expect(await comeBack({ error: 'access_denied', state })).toMatchObject({ status: 200 })
    const saved = await comeBack({ code: 'bing-code-1', state }, { host: 'canonry.localhost:4100', cookie: setCookie.split(';')[0]! })
    expect(saved.status).toBe(200)
    expect(String(saved.headers['set-cookie'])).toContain('Max-Age=0')
    expect(connections.get(DOMAIN)?.oauth?.accessToken).toBe('bing-access')
  })
})
