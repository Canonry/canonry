import { createHash, randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { exchangeCode, getSignInServiceUrl, refreshAccessToken } from '@canonry/canonry-integration-google'
import { bingSignInServiceUrl, exchangeBingCode, renewBingToken } from '@canonry/canonry-integration-bing'
import type { GoogleConnectionType } from '@canonry/canonry-contracts'
import { RateLimit, visitorKey } from '../src/http.js'
import { createConnectServer, type AuditEvent } from '../src/server.js'
import { holdPort } from '../../../packages/canonry/test/helpers/hold-port.js'

const google = { clientId: 'canonry-client', clientSecret: 'canonry-google-secret' }
const bing = { clientId: 'canonry-bing-client', clientSecret: 'canonry-bing-secret' }
const bingHome = 'http://localhost:4100/api/v1/bing/callback'
const home = 'http://localhost:4100/api/v1/google/callback'
const away = 'https://seo.example.com/api/v1/google/callback'
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => { vi.unstubAllGlobals(); vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

/** The service, a stand-in for Google's token endpoint, and the calls an install makes. */
async function setup(trustedProxies = 0, sources: GoogleConnectionType[] = ['gsc'], withBing = false) {
  const events: AuditEvent[] = []
  const held = await holdPort()
  cleanups.push(() => { held.close() })
  const issuer = `http://127.0.0.1:${held.port}`
  const run = async () => {
    const server = createConnectServer({ origin: issuer, google, ...(withBing ? { bing } : {}), sources, trustedProxies, host: '127.0.0.1', port: held.port }, event => events.push(event))
    held.server = server
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => { server.closeAllConnections(); server.close() })
  }
  await run()

  const toGoogle: Record<string, string>[] = []
  let googleAnswer = (): Response => Response.json({ access_token: 'google-access', refresh_token: 'google-refresh', expires_in: 3600, scope: 'read', token_type: 'Bearer', id_token: 'not-for-installs' })
  const toBing: Record<string, string>[] = []
  let bingAnswer = (): Response => Response.json({ access_token: 'bing-access', refresh_token: 'bing-refresh', expires_in: 3599, token_type: 'bearer' })
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === 'https://www.bing.com/webmasters/oauth/token') {
      toBing.push(Object.fromEntries(new URLSearchParams(init?.body as string)))
      return bingAnswer()
    }
    if (String(input) !== 'https://oauth2.googleapis.com/token') return realFetch(input, init)
    toGoogle.push(Object.fromEntries(new URLSearchParams(init?.body as string)))
    return googleAnswer()
  })

  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const get = (path: string, cookie = '') => fetch(`${issuer}${path}`, { redirect: 'manual', headers: { cookie, connection: 'close' } })
  return {
    issuer, events, toGoogle, toBing, verifier, challenge, get,
    client: { signInService: issuer },
    /** A new process, as after a deploy. */
    restart: run,
    answerWith: (status: number, body: unknown) => { googleAnswer = () => Response.json(body, { status }) },
    answerBingWith: (status: number, body: unknown) => { bingAnswer = () => Response.json(body, { status }) },
    async startBing(returnTo: string) {
      const response = await get(bingSignInServiceUrl(issuer, returnTo, 'install-state', challenge).slice(issuer.length))
      return { response, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' }
    },
    async start(returnTo: string, source: GoogleConnectionType = 'gsc') {
      const response = await get(getSignInServiceUrl(issuer, source, returnTo, 'install-state', challenge).slice(issuer.length))
      return { response, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' }
    },
  }
}
const location = (response: Response) => new URL(response.headers.get('location')!)

describe('Google sign-in for installs', () => {
  it('signs in an install on the same computer and keeps the app secret and tokens to itself', async () => {
    const service = await setup()
    const { response, cookie } = await service.start(home)
    expect(response.status).toBe(303)
    const asked = location(response)
    expect(asked.origin).toBe('https://accounts.google.com')
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({
      client_id: 'canonry-client', redirect_uri: `${service.issuer}/google/callback`,
      scope: 'https://www.googleapis.com/auth/webmasters.readonly', code_challenge_method: 'S256',
    })
    const back = `/google/callback?code=google-code&state=${asked.searchParams.get('state')}`

    // Another browser cannot finish it, not even in the middle of a sign-in of its own.
    expect((await service.get(back)).status).toBe(400)
    expect((await service.get(back, (await service.start(home)).cookie)).status).toBe(400)
    // A deploy in the middle breaks nothing.
    await service.restart()
    const returned = await service.get(back, cookie)
    expect(returned.status).toBe(303)
    const install = location(returned)
    expect(install.origin + install.pathname).toBe(home)
    expect(install.searchParams.get('state')).toBe('install-state')
    const code = install.searchParams.get('code')!
    expect(code).not.toBe('google-code')
    expect(returned.headers.get('set-cookie')).toContain('Max-Age=0')
    await service.restart()

    expect(await exchangeCode(service.client, code, home, service.verifier)).toEqual({ access_token: 'google-access', refresh_token: 'google-refresh', expires_in: 3600, scope: 'read', token_type: 'Bearer' })
    expect(service.toGoogle[0]).toMatchObject({ client_id: 'canonry-client', client_secret: 'canonry-google-secret', code: 'google-code', redirect_uri: `${service.issuer}/google/callback` })
    expect(createHash('sha256').update(service.toGoogle[0]!.code_verifier!).digest('base64url')).toBe(asked.searchParams.get('code_challenge'))
    await refreshAccessToken(service.client, 'google-refresh')
    expect(service.toGoogle[1]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'google-refresh', client_secret: 'canonry-google-secret' })
    expect(service.toGoogle).toHaveLength(2)
    const kept = JSON.stringify(service.events) + cookie + install.toString().replace(/&state=.*/, '')
    for (const value of ['google-access', 'google-refresh', 'google-code', 'canonry-google-secret', 'install-state']) expect(kept).not.toContain(value)
  })

  it('names the address first when the sign-in ends on another computer', async () => {
    const service = await setup()
    const { response, cookie } = await service.start(away)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    const page = await response.text()
    expect(page).toContain('Canonry at <strong>seo.example.com</strong> asks to read your Search Console data.')
    const [next, cancel] = [...page.matchAll(/href="([^"]+)"/g)].map(match => new URL(match[1]!.replaceAll('&amp;', '&')))
    expect(next!.origin).toBe('https://accounts.google.com')
    expect(cancel!.toString()).toBe(`${away}?error=access_denied&state=install-state`)
    const returned = await service.get(`/google/callback?error=access_denied&state=${next!.searchParams.get('state')}`, cookie)
    expect(location(returned).toString()).toBe(`${away}?error=access_denied&state=install-state`)
  })

  it('reads Analytics only where it is turned on, and never together with Search Console', async () => {
    const released = await setup()
    expect((await released.start(home, 'ga4')).response.status).toBe(400)
    const service = await setup(0, ['gsc', 'ga4'])
    const scopeOf = async (source: GoogleConnectionType) => location((await service.start(home, source)).response).searchParams.get('scope')
    expect(await scopeOf('ga4')).toBe('https://www.googleapis.com/auth/analytics.readonly')
    expect(await scopeOf('gsc')).toBe('https://www.googleapis.com/auth/webmasters.readonly')
    expect((await service.start(home, 'gbp')).response.status).toBe(400)
    expect(await (await service.start(away, 'ga4')).response.text()).toContain('asks to read your Google Analytics data.')
  })

  it('gives tokens only to the server that started the sign-in', async () => {
    const service = await setup()
    const newCode = async () => {
      const { response, cookie } = await service.start(home)
      const returned = await service.get(`/google/callback?code=c&state=${location(response).searchParams.get('state')}`, cookie)
      return location(returned).searchParams.get('code')!
    }
    await expect(exchangeCode(service.client, await newCode(), home, randomBytes(32).toString('base64url'))).rejects.toThrow('invalid_grant')
    await expect(exchangeCode(service.client, await newCode(), away, service.verifier)).rejects.toThrow('invalid_grant')
    expect(service.toGoogle).toHaveLength(0)
  })

  it.each([
    ['another website path', { return_to: 'https://seo.example.com/collect' }],
    ['plain http on another computer', { return_to: 'http://seo.example.com/api/v1/google/callback' }],
    ['a look-alike local address', { return_to: 'http://localhost.example.com/google/callback' }],
    ['a login in the address', { return_to: 'https://google.com@seo.example.com/google/callback' }],
    ['extra parameters', { return_to: `${away}?code=planted` }],
    ['a script address', { return_to: 'javascript:alert(1)//google/callback' }],
    ['a source without the built-in sign-in', { source: 'ga4' }],
    ['no proof key', { code_challenge: '' }],
    ['a readable proof key', { code_challenge_method: 'plain' }],
    ['no state', { state: '' }],
  ])('refuses a start with %s', async (_name, change) => {
    const service = await setup()
    const query = new URLSearchParams({ source: 'gsc', return_to: home, state: 's', code_challenge: service.challenge, code_challenge_method: 'S256', ...change })
    const response = await service.get(`/google/start?${query}`)
    expect(response.status).toBe(400)
    expect(response.headers.get('location')).toBeNull()
  })

  it('tells an ended Google sign-in apart from a problem on this side', async () => {
    const service = await setup()
    const refusal = () => refreshAccessToken(service.client, 'google-refresh').then(() => undefined, (error: unknown) => error)
    service.answerWith(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
    expect(await refusal()).toMatchObject({ refreshError: 'invalid_grant' })
    // A wrong secret here must not make every install drop its connection.
    service.answerWith(401, { error: 'invalid_client', error_description: 'canonry-google-secret' })
    const wrongSecret = await refusal() as Error
    expect(wrongSecret.message).toContain('(503): temporarily_unavailable')
    expect(wrongSecret.message).not.toContain('canonry-google-secret')
    expect(service.events.at(-1)).toMatchObject({ route: '/google/token', status: 503, problem: 'google_refused_app' })
    service.answerWith(429, {})
    expect(await refusal()).toMatchObject({ statusCode: 429 })
  })

  it('does not take its cookie as a code, or a code after five minutes', async () => {
    const service = await setup()
    const { response, cookie } = await service.start(home)
    await expect(exchangeCode(service.client, cookie.split('=')[1]!, home, service.verifier)).rejects.toThrow('invalid_grant')
    const returned = await service.get(`/google/callback?code=c&state=${location(response).searchParams.get('state')}`, cookie)
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 5 * 60_000 + 1)
    await expect(exchangeCode(service.client, location(returned).searchParams.get('code')!, home, service.verifier)).rejects.toThrow('invalid_grant')
    expect(service.toGoogle).toHaveLength(0)
  })
})

describe('Bing sign-in for installs', () => {
  it('signs in read-only and keeps the app secret, tokens and codes to itself', async () => {
    const service = await setup(0, ['gsc'], true)
    const { response, cookie } = await service.startBing(bingHome)
    expect(response.status).toBe(303)
    const asked = location(response)
    const { state, ...query } = Object.fromEntries(asked.searchParams)
    expect(asked.origin + asked.pathname).toBe('https://www.bing.com/webmasters/oauth/authorize')
    expect(query).toEqual({ response_type: 'code', client_id: 'canonry-bing-client', redirect_uri: `${service.issuer}/bing/callback`, scope: 'webmaster.read' })

    // A second sign-in of the same browser, to Google, leaves this one alone and cannot finish it.
    const other = await service.start(home)
    expect((await service.get(`/bing/callback?code=c&state=${state}`, other.cookie)).status).toBe(400)
    expect((await service.get(`/google/callback?code=c&state=${state}`, cookie)).status).toBe(400)
    const returned = await service.get(`/bing/callback?code=bing-code&state=${state}`, `${cookie}; ${other.cookie}`)
    const install = location(returned)
    expect(install.origin + install.pathname).toBe(bingHome)
    expect(install.searchParams.get('state')).toBe('install-state')
    const code = install.searchParams.get('code')!

    await expect(exchangeBingCode(service.client, code, bingHome, randomBytes(32).toString('base64url'))).rejects.toThrow()
    await expect(exchangeCode(service.client, code, bingHome, service.verifier)).rejects.toThrow('invalid_grant')
    expect([service.toBing, service.toGoogle]).toEqual([[], []])
    expect(await exchangeBingCode(service.client, code, bingHome, service.verifier)).toMatchObject({ accessToken: 'bing-access', refreshToken: 'bing-refresh' })
    await renewBingToken(service.client, 'bing-refresh')
    expect(service.toBing).toEqual([
      { grant_type: 'authorization_code', code: 'bing-code', redirect_uri: `${service.issuer}/bing/callback`, client_id: 'canonry-bing-client', client_secret: 'canonry-bing-secret' },
      { grant_type: 'refresh_token', refresh_token: 'bing-refresh', client_id: 'canonry-bing-client', client_secret: 'canonry-bing-secret' },
    ])
    const kept = JSON.stringify(service.events) + cookie + code
    for (const value of ['bing-access', 'bing-refresh', 'bing-code', 'canonry-bing-secret', 'install-state']) expect(kept).not.toContain(value)
  })

  it('names the address first when the sign-in ends on another computer, and only returns to a Bing callback', async () => {
    const service = await setup(0, ['gsc'], true)
    const { response } = await service.startBing('https://seo.example.com/api/v1/bing/callback')
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('Canonry at <strong>seo.example.com</strong> asks to read your Bing Webmaster Tools data.')
    for (const address of [away, 'http://seo.example.com/api/v1/bing/callback', `${bingHome}?code=planted`]) {
      expect((await service.startBing(address)).response.status, address).toBe(400)
    }
  })

  it('tells an ended Bing sign-in apart from a problem on this side', async () => {
    const service = await setup(0, ['gsc'], true)
    const refusal = () => renewBingToken(service.client, 'bing-refresh').then(() => undefined, (error: unknown) => error as Error & { isTemporary?: boolean })
    service.answerBingWith(400, { error: 'invalid_grant' })
    expect(await refusal()).toMatchObject({ isTemporary: false })
    // A wrong secret here must not make every install drop its connection.
    service.answerBingWith(400, { error: 'invalid_client', error_description: 'canonry-bing-secret' })
    const wrongSecret = await refusal()
    expect(wrongSecret).toMatchObject({ isTemporary: true })
    expect(wrongSecret!.message).not.toContain('canonry-bing-secret')
    expect(service.events.at(-1)).toMatchObject({ route: '/bing/token', status: 503, problem: 'bing_refused_app' })
  })

  it('does not exist until its app is set up', async () => {
    const service = await setup()
    expect((await service.startBing(bingHome)).response.status).toBe(404)
    expect((await service.get('/bing/callback?code=c&state=s')).status).toBe(404)
  })
})

describe('rate limit', () => {
  it('counts the visitor the last trusted proxy saw, never one the visitor names', () => {
    expect(visitorKey('10.0.0.1', '9.9.9.9, 203.0.113.7', 1)).toBe('203.0.113.7')
    expect(visitorKey('10.0.0.1', '9.9.9.9, 203.0.113.7, 10.1.1.1', 2)).toBe('203.0.113.7')
    expect(visitorKey('10.0.0.1', '9.9.9.9', 0)).toBe('10.0.0.1')
    expect(visitorKey('::ffff:10.0.0.1', undefined, 1)).toBe('10.0.0.1')
    expect(visitorKey('10.0.0.1', 'not-an-address', 1)).toBe('10.0.0.1')
    expect(visitorKey('10.0.0.1', '2001:db8:1:2:3:4:5:6', 1)).toBe('2001:db8:1:2::/64')
    expect(visitorKey('10.0.0.1', '2001:db8::9', 1)).toBe('2001:db8:0:0::/64')
  })

  it('stops one visitor without stopping the others', async () => {
    const service = await setup(1)
    const ask = (from: string) => fetch(`${service.issuer}/google/other`, { headers: { 'x-forwarded-for': from, connection: 'close' } }).then(response => response.status)
    expect(new Set(await Promise.all(Array.from({ length: 120 }, () => ask('203.0.113.7'))))).toEqual(new Set([404]))
    expect(await ask('203.0.113.7')).toBe(429)
    expect(await ask('8.8.8.8, 203.0.113.7')).toBe(429)
    expect(await ask('203.0.113.8')).toBe(404)
    const full = new RateLimit(1, 2)
    expect(['a', 'b', 'c', 'c'].map(key => full.allows(key, 0))).toEqual([true, true, true, false])
    expect(full.allows('c', 60_000)).toBe(true)
  })
})
