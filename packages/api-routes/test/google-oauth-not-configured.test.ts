/**
 * An instance with no Google OAuth client refuses Google routes with the
 * cause and the setup commands, not only "not configured": an agent hits this
 * during setup, and the CLI's text output prints nothing but the message.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects } from '@canonry/canonry-db'
import { AppError, type GoogleConnectionType } from '@canonry/canonry-contracts'
import { googleRoutes, type GoogleConnectionRecord } from '../src/google.js'

const dirs: string[] = []
afterEach(() => { vi.unstubAllGlobals(); for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

type Client = { clientId?: string; clientSecret?: string }

/** `clients` is read on every call, so a test can save an app in the middle of a sign-in. */
function buildApp(clients: { own?: Client; signInService?: string; sources?: GoogleConnectionType[] } = {}) {
  let connection: GoogleConnectionRecord | undefined
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-oauth-missing-'))
  dirs.push(tmpDir)
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const now = new Date().toISOString()
  db.insert(projects).values({ id: 'p-demo', name: 'demo', displayName: 'Demo', canonicalDomain: 'example.com', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  const app = Fastify()
  app.decorate('db', db)
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) return reply.status(error.statusCode).send(error.toJSON())
    throw error
  })
  app.register(googleRoutes, {
    getGoogleAuthConfig: () => clients.own ?? {},
    googleSignInService: clients.signInService,
    googleSignInSources: clients.sources,
    googleConnectionStore: {
      listConnections: () => connection ? [connection] : [],
      getConnection: (_domain, type) => connection?.connectionType === type ? connection : undefined,
      upsertConnection: record => (connection = record),
      updateConnection: (_domain, _type, patch) => connection && Object.assign(connection, patch),
      deleteConnection: () => false,
    },
    googleStateSecret: 'test-secret-32-bytes-long-enough!',
  })
  return app
}

describe('Google routes without an OAuth client', () => {
  it('names the setup commands for Search Console and Analytics', async () => {
    const app = buildApp()
    const response = await app.inject({ method: 'GET', url: '/projects/demo/google/properties' })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({ error: {
      code: 'VALIDATION_ERROR',
      message: 'Google OAuth is not configured on this instance. Set the Google OAuth client in Settings, then connect Search Console from the project. From the CLI: `canonry settings google --client-id <id> --client-secret <secret> --target server`, then `canonry google connect <project>`.',
      details: { reason: 'google-oauth-not-configured', remediation: 'Set the Google OAuth client in Settings, then connect Search Console from the project. From the CLI: `canonry settings google --client-id <id> --client-secret <secret> --target server`, then `canonry google connect <project>`.' },
    } })
    await app.close()
  })

  it('points a GA4 connect at --type ga4, not at Search Console', async () => {
    const app = buildApp()
    const response = await app.inject({ method: 'POST', url: '/projects/demo/google/connect', payload: { type: 'ga4' } })
    expect(response.statusCode).toBe(400)
    expect(response.json().error.message).toBe('Google OAuth is not configured on this instance. Set the Google OAuth client in Settings, then connect Google Analytics from the project. From the CLI: `canonry settings google --client-id <id> --client-secret <secret> --target server`, then `canonry google connect <project> --type ga4`.')
    const gsc = await app.inject({ method: 'POST', url: '/projects/demo/google/connect', payload: { type: 'gsc' } })
    expect(gsc.json().error.message).toMatch(/then `canonry google connect <project>`\.$/)
    await app.close()
  })

  it('points Business Profile at its own connect command', async () => {
    const app = buildApp()
    const businessProfile = 'Google OAuth is not configured on this instance. Set the Google OAuth client in Settings, then connect Business Profile from the project. From the CLI: `canonry settings google --client-id <id> --client-secret <secret> --target server`, then `canonry gbp connect <project>`.'
    const response = await app.inject({ method: 'GET', url: '/projects/demo/gbp/accounts' })
    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: businessProfile,
      details: { reason: 'google-oauth-not-configured' },
    })
    // `canonry gbp connect` starts here, on the shared Google connect route.
    const connect = await app.inject({ method: 'POST', url: '/projects/demo/google/connect', payload: { type: 'gbp' } })
    expect(connect.statusCode).toBe(400)
    expect(connect.json().error.message).toBe(businessProfile)
    const discover = await app.inject({ method: 'POST', url: '/projects/demo/gbp/locations/discover', payload: {} })
    expect(discover.json().error.message).toBe(businessProfile)
    await app.close()
  })

  it('sets the client on the server the CLI talks to, so a remote server is not missed', async () => {
    const app = buildApp()
    const response = await app.inject({ method: 'GET', url: '/projects/demo/google/properties' })
    // The command's default writes only the local config file.
    expect(response.json().error.details.remediation).toContain('--target server`')
    await app.close()
  })
})

describe('the built-in Google app', () => {
  const signInService = 'https://sign-in.example'
  const own = { clientId: 'own-client', clientSecret: 'own-secret' }
  const readOnly = 'https://www.googleapis.com/auth/webmasters.readonly'
  const local = { host: 'localhost:4100' }

  it('connects Search Console read-only, stays with the app that signed in, and hands over to an own app', async () => {
    const clients: Parameters<typeof buildApp>[0] = { signInService }
    const app = buildApp(clients)
    const tokenRequests: URLSearchParams[] = []
    const askedAt: string[] = []
    let scope = readOnly
    let refreshToken: string | undefined = 'refresh-1'
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const address = url instanceof Request ? url.url : String(url)
      if (address === 'https://oauth2.googleapis.com/token' || address === `${signInService}/google/token`) {
        askedAt.push(new URL(address).host)
        tokenRequests.push(new URLSearchParams(init?.body as string))
        // Already expired, so every later call has to refresh.
        return Response.json({ access_token: 'access', refresh_token: refreshToken, expires_in: 0, scope, token_type: 'Bearer' })
      }
      return Response.json({ siteEntry: [] })
    }))
    const connect = async () => {
      const res = await app.inject({ method: 'POST', url: '/projects/demo/google/connect', headers: local, payload: { type: 'gsc', propertyId: 'sc-domain:example.com' } })
      expect(res.statusCode, res.body).toBe(200)
      return new URL(res.json<{ authUrl: string }>().authUrl)
    }
    const finish = (state: string) => app.inject({ method: 'GET', url: `/projects/demo/google/callback?code=c&state=${encodeURIComponent(state)}` })

    const asked = await connect()
    expect(asked.origin + asked.pathname).toBe(`${signInService}/google/start`)
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({ source: 'gsc', return_to: 'http://localhost:4100/api/v1/projects/demo/google/callback', code_challenge_method: 'S256' })

    // Someone saves their own app while the Google window is open.
    clients.own = own
    expect((await finish(asked.searchParams.get('state')!)).statusCode).toBe(200)
    const exchange = Object.fromEntries(tokenRequests[0]!)
    // The service adds the app's ID and secret. This server has neither, and must not send its own.
    expect(exchange).toEqual({ grant_type: 'authorization_code', code: 'c', redirect_uri: asked.searchParams.get('return_to'), code_verifier: expect.any(String) })
    expect(crypto.createHash('sha256').update(exchange.code_verifier!).digest('base64url')).toBe(asked.searchParams.get('code_challenge'))
    const connections = await app.inject({ method: 'GET', url: '/projects/demo/google/connections' })
    expect(connections.json()).toMatchObject([{ googleApp: 'canonry', scopes: [readOnly] }])

    expect((await app.inject({ method: 'GET', url: '/projects/demo/google/properties' })).statusCode).toBe(200)
    expect(Object.fromEntries(tokenRequests[1]!)).toEqual({ grant_type: 'refresh_token', refresh_token: 'refresh-1' })
    expect(askedAt).toEqual(['sign-in.example', 'sign-in.example'])

    // What only an own app may do is refused before Google is asked.
    const refusals = async () => [
      await app.inject({ method: 'POST', url: '/projects/demo/google/gsc/sitemaps/submit', payload: { sitemapUrls: ['https://example.com/sitemap.xml'] } }),
      await app.inject({ method: 'POST', url: '/projects/demo/google/indexing/request', payload: { urls: ['https://example.com/'] } }),
    ].map(res => res.json<{ error: { message: string; details: { reason: string } } }>().error)
    delete clients.own
    for (const error of await refusals()) {
      expect(error.details.reason).toBe('google-own-app-needed')
      expect(error.message).toContain('canonry settings google --client-id')
    }
    clients.own = own
    for (const error of await refusals()) {
      expect(error.details.reason).toBe('google-own-app-needed')
      expect(error.message).not.toContain('canonry settings google')
    }
    expect(tokenRequests).toHaveLength(2)

    // Google sends no new refresh token: the one of the other app must not be kept.
    scope = 'https://www.googleapis.com/auth/webmasters https://www.googleapis.com/auth/indexing'
    refreshToken = undefined
    const again = await connect()
    expect(again.searchParams.get('client_id')).toBe('own-client')
    expect(again.searchParams.get('scope')).toBe(scope)
    expect((await finish(again.searchParams.get('state')!)).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/projects/demo/google/connections' })).json()).toMatchObject([{ googleApp: 'own' }])
    await app.inject({ method: 'GET', url: '/projects/demo/google/properties' })
    expect(askedAt.slice(2)).toEqual(['oauth2.googleapis.com'])
    await app.close()
  })

  it('is offered for Search Console only, and only where the tokens return safely', async () => {
    const app = buildApp({ signInService })
    const connect = (type: string, publicUrl?: string) => app.inject({ method: 'POST', url: '/projects/demo/google/connect', headers: local, payload: { type, publicUrl } })
    const remote = await connect('gsc', 'https://canonry.example')
    expect(new URL(remote.json().authUrl).searchParams.get('return_to')).toBe('https://canonry.example/api/v1/google/callback')
    const plain = await connect('gsc', 'http://canonry.example')
    expect(plain.statusCode).toBe(400)
    expect(plain.json().error.message).toMatch(/^The built-in Google sign-in needs a safe address to return to\./)
    // Analytics is a sign-in of its own. Business Profile is not part of Canonry's app.
    expect(new URL((await connect('ga4')).json().authUrl).searchParams.get('source')).toBe('ga4')
    expect((await connect('gbp')).json().error.message).toMatch(/^Google OAuth is not configured on this instance\./)
    expect((await app.inject({ method: 'GET', url: '/projects/demo/gbp/accounts' })).json().error.message).toMatch(/^Google OAuth is not configured/)
    await app.close()

    // A server that offers less refuses the rest.
    const narrow = buildApp({ signInService, sources: ['gsc'] })
    const analytics = await narrow.inject({ method: 'POST', url: '/projects/demo/google/connect', headers: local, payload: { type: 'ga4' } })
    expect(analytics.json().error.message).toMatch(/^Google OAuth is not configured on this instance\./)
    await narrow.close()
  })
})
