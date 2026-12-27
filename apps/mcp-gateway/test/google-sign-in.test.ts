import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gatewayConfigSchema } from '@canonry/canonry-config'
import { exchangeCode, getSignInServiceUrl, refreshAccessToken } from '@canonry/canonry-integration-google'
import { createGateway, type GatewayAuditEvent } from '../src/server.js'
import { holdPort } from '../../../packages/canonry/test/helpers/hold-port.js'

const google = { clientId: 'canonry-client', clientSecret: 'canonry-google-secret' }
const home = 'http://localhost:4100/api/v1/google/callback'
const away = 'https://seo.example.com/api/v1/google/callback'
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => { vi.unstubAllGlobals(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

/** A gateway, a stand-in for Google's token endpoint, and the calls an install makes. */
async function setup(client: typeof google | null = google) {
  const held = await holdPort()
  cleanups.push(() => { held.close() })
  const issuer = `http://127.0.0.1:${held.port}`
  const directory = mkdtempSync(join(tmpdir(), 'canonry-gateway-google-'))
  const events: GatewayAuditEvent[] = []
  const gateway = createGateway(
    gatewayConfigSchema.parse({ issuer, port: held.port, development: true, databasePath: join(directory, 'gateway.sqlite'),
      clients: [{ client_id: 'any', client_name: 'Any', redirect_uris: ['http://127.0.0.1:47001/callback'] }],
      tenants: [{ id: 'any', displayName: 'Any', origin: 'https://any.example', issuer: 'https://any.example', resource: 'https://any.example/api/v1/mcp', mcpUrl: 'https://any.example/api/v1/mcp/readonly', enabled: false, protocolVersions: ['2025-11-25'], catalogVersion: 'canonry-readonly-v1' }] }),
    { vaultKey: randomBytes(32), cookieKeys: [randomBytes(32).toString('hex')], ...(client ? { google: client } : {}) },
    event => events.push(event),
  )
  held.server = gateway.server
  await new Promise<void>(resolve => gateway.server.listen(0, '127.0.0.1', resolve))
  cleanups.push(async () => { await gateway.close(); rmSync(directory, { recursive: true, force: true }) })

  const toGoogle: Record<string, string>[] = []
  let googleAnswer = (): Response => Response.json({ access_token: 'google-access', refresh_token: 'google-refresh', expires_in: 3600, scope: 'read', token_type: 'Bearer', id_token: 'not-for-installs' })
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) !== 'https://oauth2.googleapis.com/token') return realFetch(input, init)
    toGoogle.push(Object.fromEntries(new URLSearchParams(init?.body as string)))
    return googleAnswer()
  })

  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const get = (path: string, cookie = '') => fetch(`${issuer}${path}`, { redirect: 'manual', headers: { cookie, connection: 'close' } })
  return {
    issuer, events, toGoogle, verifier, challenge, get,
    service: { signInService: issuer },
    files: () => readdirSync(directory).map(name => readFileSync(join(directory, name), 'latin1')).join(''),
    answerWith: (status: number, body: unknown) => { googleAnswer = () => Response.json(body, { status }) },
    async start(returnTo: string) {
      const response = await get(getSignInServiceUrl(issuer, 'gsc', returnTo, 'install-state', challenge).slice(issuer.length))
      return { response, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' }
    },
  }
}
const location = (response: Response) => new URL(response.headers.get('location')!)

describe('Google sign-in for installs', () => {
  it('signs in an install on the same computer and keeps the app secret and tokens to itself', async () => {
    const gateway = await setup()
    const { response, cookie } = await gateway.start(home)
    expect(response.status).toBe(303)
    const asked = location(response)
    expect(asked.origin).toBe('https://accounts.google.com')
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({
      client_id: 'canonry-client', redirect_uri: `${gateway.issuer}/google/callback`,
      scope: 'https://www.googleapis.com/auth/webmasters.readonly', code_challenge_method: 'S256',
    })
    const back = `/google/callback?code=google-code&state=${asked.searchParams.get('state')}`

    // Someone else's browser cannot finish or use up this sign-in.
    expect((await gateway.get(back)).status).toBe(400)
    expect((await gateway.get(back, `canonry_google=${randomBytes(32).toString('base64url')}`)).status).toBe(400)
    const returned = await gateway.get(back, cookie)
    expect(returned.status).toBe(303)
    const install = location(returned)
    expect(install.origin + install.pathname).toBe(home)
    expect(install.searchParams.get('state')).toBe('install-state')
    const code = install.searchParams.get('code')!
    expect(code).not.toBe('google-code')
    expect((await gateway.get(back, cookie)).status).toBe(400)

    expect(await exchangeCode(gateway.service, code, home, gateway.verifier)).toEqual({ access_token: 'google-access', refresh_token: 'google-refresh', expires_in: 3600, scope: 'read', token_type: 'Bearer' })
    expect(gateway.toGoogle[0]).toMatchObject({ client_id: 'canonry-client', client_secret: 'canonry-google-secret', code: 'google-code', redirect_uri: `${gateway.issuer}/google/callback` })
    expect(createHash('sha256').update(gateway.toGoogle[0]!.code_verifier!).digest('base64url')).toBe(asked.searchParams.get('code_challenge'))
    await expect(exchangeCode(gateway.service, code, home, gateway.verifier)).rejects.toThrow('invalid_grant')

    await refreshAccessToken(gateway.service, 'google-refresh')
    expect(gateway.toGoogle[1]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'google-refresh', client_secret: 'canonry-google-secret' })
    expect(gateway.toGoogle).toHaveLength(2)
    const kept = gateway.files() + JSON.stringify(gateway.events)
    for (const value of ['google-access', 'google-refresh', 'google-code', 'canonry-google-secret', 'install-state', code]) expect(kept).not.toContain(value)
  })

  it('names the address first when the sign-in ends on another computer', async () => {
    const gateway = await setup()
    const { response, cookie } = await gateway.start(away)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    const page = await response.text()
    expect(page).toContain('Canonry at <strong>seo.example.com</strong> asks to read your Search Console data.')
    const [next, cancel] = [...page.matchAll(/href="([^"]+)"/g)].map(match => new URL(match[1]!.replaceAll('&amp;', '&')))
    expect(next!.origin).toBe('https://accounts.google.com')
    expect(cancel!.toString()).toBe(`${away}?error=access_denied&state=install-state`)
    const returned = await gateway.get(`/google/callback?error=access_denied&state=${next!.searchParams.get('state')}`, cookie)
    expect(location(returned).toString()).toBe(`${away}?error=access_denied&state=install-state`)
  })

  it('gives tokens only to the server that started the sign-in', async () => {
    const gateway = await setup()
    const newCode = async () => {
      const { response, cookie } = await gateway.start(home)
      const returned = await gateway.get(`/google/callback?code=c&state=${location(response).searchParams.get('state')}`, cookie)
      return location(returned).searchParams.get('code')!
    }
    await expect(exchangeCode(gateway.service, await newCode(), home, randomBytes(32).toString('base64url'))).rejects.toThrow('invalid_grant')
    await expect(exchangeCode(gateway.service, await newCode(), away, gateway.verifier)).rejects.toThrow('invalid_grant')
    expect(gateway.toGoogle).toHaveLength(0)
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
    const gateway = await setup()
    const query = new URLSearchParams({ source: 'gsc', return_to: home, state: 's', code_challenge: gateway.challenge, code_challenge_method: 'S256', ...change })
    const response = await gateway.get(`/google/start?${query}`)
    expect(response.status).toBe(400)
    expect(response.headers.get('location')).toBeNull()
  })

  it('tells an ended Google sign-in apart from a problem on this side', async () => {
    const gateway = await setup()
    const refusal = () => refreshAccessToken(gateway.service, 'google-refresh').then(() => undefined, (error: unknown) => error)
    gateway.answerWith(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
    expect(await refusal()).toMatchObject({ refreshError: 'invalid_grant' })
    // A wrong secret here must not make every install drop its connection.
    gateway.answerWith(401, { error: 'invalid_client', error_description: 'canonry-google-secret' })
    const wrongSecret = await refusal() as Error
    expect(wrongSecret.message).toContain('(503): temporarily_unavailable')
    expect(wrongSecret.message).not.toContain('canonry-google-secret')
    expect(gateway.events.at(-1)).toMatchObject({ status: 503, errorClass: 'upstream', code: 'upstream_http_error' })
    gateway.answerWith(429, {})
    expect(await refusal()).toMatchObject({ statusCode: 429 })
  })

  it('does not exist without a Google app', async () => {
    const gateway = await setup(null)
    expect((await gateway.start(home)).response.status).toBe(404)
  })
})
