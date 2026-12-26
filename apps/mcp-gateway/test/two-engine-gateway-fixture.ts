import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gatewayConfigSchema, type GatewayConfig } from '@canonry/canonry-config'
import { canonicalMeasurementPlanV2Json, UserRoles } from '@canonry/canonry-contracts'
import { measurementPlans, measurementPlanVersions, users } from '@canonry/canonry-db'
import { afterAll, beforeAll, expect } from 'vitest'
import { JSDOM } from 'jsdom'
import { startSyntheticMcpInstance, type SyntheticMcpInstance } from '../../../packages/canonry/test/mcp-gateway-fixture.js'
import { handoffTarget } from '../../../packages/canonry/test/oauth-handoff.js'
import { holdPort } from '../../../packages/canonry/test/helpers/hold-port.js'
import { measurementPlanV2Fixture } from '../../../packages/api-routes/test/measurement-plan-v2-fixture.js'
import { createGateway } from '../src/server.js'

export interface TokenPair { access_token: string; refresh_token: string; token_type: string; scope: string }
interface RpcMessage { result?: Record<string, unknown>; error?: { code: number; message: string }; id?: number }
interface McpConnection { endpoint: string; token: string; protocol: string; sessionId?: string }
interface AuthorizationAttempt { browser: Browser; verifier: string; state: string; upstream: URL; interaction: URL; resource: string }

/** Keep explicit listener restarts independent of Node's shared HTTP socket pool. */
export function fixtureFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('connection', 'close')
  return fetch(input, { ...init, headers })
}

/** Modern transport attaches server identity outside the unchanged business result. */
export function businessResult(result: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!result) return undefined
  const original = { ...result }
  if (original._meta && typeof original._meta === 'object') {
    const metadata = { ...original._meta } as Record<string, unknown>
    delete metadata['io.modelcontextprotocol/serverInfo']
    if (Object.keys(metadata).length) original._meta = metadata
    else delete original._meta
  }
  return original
}

export function businessCatalog(result: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!result) return undefined
  const tools = result.tools as Array<Record<string, unknown>>
  return { ...businessResult(result), tools: tools.filter(tool => tool.name !== 'canonry_gateway_profile').map(tool => {
    const original = { ...tool }
    delete original.securitySchemes
    if (original._meta && typeof original._meta === 'object') {
      const metadata = { ...original._meta } as Record<string, unknown>
      delete metadata.securitySchemes
      if (Object.keys(metadata).length) original._meta = metadata
      else delete original._meta
    }
    return original
  }) }
}

/** Separate browser contexts preserve real path-scoped cookies on manual redirects. */
class Browser {
  private readonly cookies = new Map<string, { origin: string; name: string; value: string; path: string }>()

  async request(url: string | URL, init: RequestInit = {}): Promise<Response> {
    const target = new URL(url)
    const headers = new Headers(init.headers)
    const cookies = [...this.cookies.values()].filter(item => item.origin === target.origin && target.pathname.startsWith(item.path))
    if (cookies.length) headers.set('cookie', cookies.map(item => `${item.name}=${item.value}`).join('; '))
    const response = await fixtureFetch(target, { ...init, headers, redirect: 'manual' })
    for (const value of response.headers.getSetCookie()) this.setCookie(target.origin, value)
    return response
  }

  setCookie(origin: string, value: string): void {
    const [pair, ...attributes] = value.split(';').map(part => part.trim())
    const separator = pair!.indexOf('=')
    const name = pair!.slice(0, separator)
    const content = pair!.slice(separator + 1)
    const path = attributes.find(item => item.toLowerCase().startsWith('path='))?.slice(5) ?? '/'
    this.cookies.set(`${origin}:${path}:${name}`, { origin, name, value: content, path })
  }

  post(url: URL, fields: Record<string, string>): Promise<Response> {
    return this.request(url, { method: 'POST', headers: { origin: url.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) })
  }
}

export function redirect(response: Response, from: URL): URL {
  const location = response.headers.get('location')
  if (!location || ![302, 303, 307].includes(response.status)) throw new Error(`Expected redirect, got ${response.status}`)
  return new URL(location, from)
}
function csrf(html: string): string {
  const value = /name="csrf" value="([^"]+)"/.exec(html)?.[1]
  if (!value) throw new Error('Expected an explicit consent form with CSRF token')
  return value
}
async function body(response: Response): Promise<RpcMessage> {
  const text = await response.text()
  if (!text) return {}
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const data = text.split('\n').find(line => line.startsWith('data: ') && /"(?:result|error)"/.test(line))
    if (!data) throw new Error('Expected an MCP result or protocol error in the event stream')
    return JSON.parse(data.slice(6)) as RpcMessage
  }
  return JSON.parse(text) as RpcMessage
}
let nextId = 1
export async function rpc(connection: McpConnection, method: string, params: Record<string, unknown> = {}) {
  const modern = connection.protocol === '2026-07-28'
  const name = method === 'resources/read' ? params.uri : params.name
  const response = await fixtureFetch(connection.endpoint, {
    method: 'POST', headers: {
      authorization: `Bearer ${connection.token}`, 'content-type': 'application/json',
      accept: 'application/json, text/event-stream', 'mcp-protocol-version': connection.protocol,
      ...(modern ? { 'mcp-method': method, ...(typeof name === 'string' ? { 'mcp-name': name } : {}) } : {}),
      ...(connection.sessionId ? { 'mcp-session-id': connection.sessionId } : {}),
    }, body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params: {
      ...params,
      ...(modern ? { _meta: { 'io.modelcontextprotocol/protocolVersion': connection.protocol, 'io.modelcontextprotocol/clientInfo': { name: 'gateway-integration', version: '1.0.0' }, 'io.modelcontextprotocol/clientCapabilities': {} } } : {}),
    } }),
  })
  return { status: response.status, headers: response.headers, message: await body(response) }
}
export async function connect(endpoint: string, token: string, protocol = '2025-11-25'): Promise<McpConnection> {
  const connection = { endpoint, token, protocol }
  if (protocol === '2026-07-28') {
    const discovery = await rpc(connection, 'server/discover')
    expect(discovery.status).toBe(200)
    expect(discovery.message.error).toBeUndefined()
    expect(discovery.headers.get('mcp-session-id')).toBeNull()
    return connection
  }
  const initialized = await rpc(connection, 'initialize', { protocolVersion: protocol, capabilities: {}, clientInfo: { name: 'gateway-integration', version: '1.0.0' } })
  expect(initialized.status).toBe(200)
  expect(initialized.message.error).toBeUndefined()
  const sessionId = initialized.headers.get('mcp-session-id') ?? undefined
  const ready = { ...connection, sessionId }
  const notified = await fixtureFetch(endpoint, {
    method: 'POST', headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': protocol, ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
    }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  })
  await notified.body?.cancel()
  expect([200, 202, 204]).toContain(notified.status)
  return ready
}

// The two engines and the gateway of the file that is running.
export let alpha: SyntheticMcpInstance
export let beta: SyntheticMcpInstance
export let betaSameIdUser: SyntheticMcpInstance['user']
export let gateway: ReturnType<typeof createGateway>
let held: Awaited<ReturnType<typeof holdPort>>
export let config: GatewayConfig
let directory: string
export let issuer: string
export const clientId = 'integration-client'
export const otherClientId = 'independent-integration-client'
export const callback = 'http://127.0.0.1:55999/client/callback'
export const secrets = { vaultKey: randomBytes(32), cookieKeys: [randomBytes(32).toString('hex')] }

export async function listen(): Promise<void> {
  gateway = createGateway(config, secrets)
  held.server = gateway.server
  await new Promise<void>((resolve, reject) => { gateway.server.once('error', reject); gateway.server.listen(0, '127.0.0.1', resolve) })
}
async function seedAdvanced(instance: SyntheticMcpInstance, name: string): Promise<void> {
  const response = await fixtureFetch(`${instance.origin}${instance.basePath}/api/v1/projects/${name}`, {
    method: 'PUT', headers: { authorization: `Bearer ${instance.rootKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ displayName: 'Northstar synthetic portfolio', canonicalDomain: 'northstar.example', country: 'US', language: 'en' }),
  })
  expect(response.status).toBe(201)
  const project = await response.json() as { id: string }
  const plan = measurementPlanV2Fixture()
  const versionId = randomUUID()
  const createdAt = new Date().toISOString()
  instance.db.transaction(tx => {
    tx.insert(measurementPlanVersions).values({ id: versionId, projectId: project.id, revision: 1, schemaVersion: 2, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: 'a'.repeat(64), compiledChecksum: plan.compiledChecksum, createdAt }).run()
    tx.insert(measurementPlans).values({ projectId: project.id, activeVersionId: versionId, createdAt, updatedAt: createdAt }).run()
  })
}
export async function begin(tenantId: string, ownAddress = false): Promise<AuthorizationAttempt> {
  const browser = new Browser()
  const verifier = randomBytes(48).toString('base64url')
  const state = randomBytes(24).toString('base64url')
  const authorize = new URL(`${issuer}/oauth/authorize`)
  const resource = ownAddress ? `${issuer}/mcp/${tenantId}` : `${issuer}/mcp`
  authorize.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: callback, resource, scope: 'read offline_access', state, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString()
  const initial = await browser.request(authorize)
  const interaction = redirect(initial, authorize)
  const selection = await browser.request(interaction)
  expect(selection.status).toBe(200)
  const text = await selection.text()
  expect(text).toContain('read-only access')
  expect(text).not.toContain('tenant-alpha')
  expect(text).not.toContain('tenant-beta')
  // A workspace's own address fills in its workspace; the form cannot change it.
  if (ownAddress) expect(JSDOM.fragment(text).querySelector('#workspace')?.getAttribute('value')).toBe(tenantId)
  const start = new URL(`${interaction.pathname}/start`, issuer)
  const selected = await browser.post(start, { csrf: csrf(text), tenant: ownAddress ? '' : tenantId, approve: 'yes' })
  expect(selected.status).toBe(200)
  const handoff = JSDOM.fragment(await selected.text())
  const refresh = handoff.querySelector('meta[http-equiv="refresh"]')?.getAttribute('content')
  if (!refresh?.startsWith('0;url=')) throw new Error('Missing workspace authorization handoff')
  const upstream = new URL(refresh.slice('0;url='.length))
  expect(upstream.origin).toBe(config.tenants.find(tenant => tenant.id === tenantId)?.origin)
  expect(handoff.querySelector('a')?.getAttribute('href')).toBe(upstream.toString())
  return { browser, verifier, state, upstream, interaction, resource }
}
export async function approveUpstream(attempt: AuthorizationAttempt, instance: SyntheticMcpInstance, user?: SyntheticMcpInstance['user']): Promise<URL> {
  expect(attempt.upstream.origin).toBe(instance.origin)
  expect(attempt.upstream.searchParams.get('resource')).toBe(instance.resource)
  expect(attempt.upstream.searchParams.get('scope')).toBe('read offline_access')
  // Exercise password login for both installations and distinct identities.
  // Other scenarios start with the fixture's real signed-in browser session,
  // then obtain their own consent, authorization code and token family.
  let consentUrl = attempt.upstream
  if (user) {
    const signInPage = await attempt.browser.request(attempt.upstream)
    expect(signInPage.status).toBe(200)
    expect(await signInPage.text()).toContain('name="password"')
    const loggedIn = await attempt.browser.post(attempt.upstream, { name: user.name, password: user.password })
    consentUrl = redirect(loggedIn, attempt.upstream)
  } else {
    attempt.browser.setCookie(instance.origin, `${instance.sessionCookie}; Path=${instance.basePath || '/'}`)
  }
  const consent = await attempt.browser.request(consentUrl)
  expect(consent.status).toBe(200)
  const token = csrf(await consent.text())
  const submit = new URL(consentUrl)
  submit.pathname += '/consent'
  const approved = await attempt.browser.post(submit, { csrf: token, approve: 'yes' })
  expect(approved.status).toBe(200)
  return handoffTarget(await approved.text())
}
export async function complete(attempt: AuthorizationAttempt, upstreamCallback: URL): Promise<string> {
  let current = upstreamCallback
  for (let remaining = 10; remaining > 0; remaining--) {
    const response = await attempt.browser.request(current)
    if (![302, 303, 307].includes(response.status)) {
      const text = await response.text()
      const title = /<title>([^<]*)<\/title>/.exec(text)?.[1] ?? 'no title'
      const heading = /<h1>([^<]*)<\/h1>/.exec(text)?.[1] ?? 'no heading'
      const fieldNames = [...text.matchAll(/name="([^"]+)"/g)].map(match => match[1])
      const path = current.pathname.replace(/(\/interaction\/)[^/]+/, '$1[interaction]').replace(/(\/oauth\/authorize\/)[^/]+/, '$1[resume]')
      throw new Error(`OAuth completion stopped at ${path}: HTTP ${response.status}; title=${title}; heading=${heading}; form fields=${fieldNames.join(',')}`)
    }
    const next = redirect(response, current)
    if (next.origin + next.pathname === callback) {
      expect(next.searchParams.get('state')).toBe(attempt.state)
      expect(next.searchParams.get('error')).toBeNull()
      const code = next.searchParams.get('code')
      if (!code) throw new Error('Outer authorization did not produce a code')
      return code
    }
    expect(next.origin).toBe(issuer)
    current = next
  }
  throw new Error('OAuth redirect limit exceeded')
}
export async function token(fields: Record<string, string>, resource = `${issuer}/mcp`): Promise<Response> {
  return fixtureFetch(`${issuer}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, resource, ...fields }) })
}
export async function login(id: string, instance: SyntheticMcpInstance, user?: SyntheticMcpInstance['user'], ownAddress = false): Promise<TokenPair> {
  const attempt = await begin(id, ownAddress)
  const code = await complete(attempt, await approveUpstream(attempt, instance, user))
  const response = await token({ grant_type: 'authorization_code', redirect_uri: callback, code, code_verifier: attempt.verifier }, attempt.resource)
  expect(response.status).toBe(200)
  const tokens = await response.json() as TokenPair
  expect(tokens.access_token).toBeTruthy()
  expect(tokens.refresh_token).toBeTruthy()
  return tokens
}
export async function projectList(connection: McpConnection): Promise<string> {
  const result = await rpc(connection, 'tools/call', { name: 'canonry_projects_list', arguments: {} })
  expect(result.status).toBe(200)
  expect(result.message.error).toBeUndefined()
  expect(result.message.result?.isError).not.toBe(true)
  return JSON.stringify(result.message.result)
}
export async function gatewayProfile(connection: McpConnection): Promise<{ id: string; name: string; nickname: string }> {
  const result = await rpc(connection, 'tools/call', { name: 'canonry_gateway_profile', arguments: {} })
  expect(result.message.error).toBeUndefined()
  expect(result.message.result?.isError).not.toBe(true)
  const profile = result.message.result?.structuredContent as { id: string; name: string; nickname: string }
  expect(profile.id).toBeTypeOf('string')
  expect(profile.name).toBeTypeOf('string')
  expect(profile.nickname).toBeTypeOf('string')
  return profile
}

/** Takes effect the next time the gateway listens. */
export function configure(next: GatewayConfig): void {
  config = next
}

/** Starts two separate engines and one gateway for the calling block, and closes them after it. */
export function useTwoEngineGateway(): void {
  beforeAll(async () => {
    process.env.CANONRY_TELEMETRY_DISABLED = '1'
    process.env.CANONRY_DISABLE_UPDATE_CHECK = '1'
    directory = mkdtempSync(join(tmpdir(), 'canonry-gateway-integration-'))
    alpha = await startSyntheticMcpInstance({ name: 'tenant-alpha' })
    beta = await startSyntheticMcpInstance({ name: 'tenant-beta', basePath: '/nested' })
    // IDs are local to an instance. Equal IDs in separate databases are different people.
    betaSameIdUser = { id: alpha.user.id, name: 'Independent beta reader', password: beta.user.password }
    const betaCredential = beta.db.$client.prepare('SELECT password_hash FROM users WHERE id = ?').get(beta.user.id) as { password_hash: string }
    beta.db.insert(users).values({ id: betaSameIdUser.id, name: betaSameIdUser.name, nameKey: betaSameIdUser.name.toLowerCase(), passwordHash: betaCredential.password_hash, role: UserRoles.viewer, createdAt: new Date().toISOString() }).run()
    await seedAdvanced(alpha, 'alpha-advanced')
    await seedAdvanced(beta, 'beta-advanced')
    held = await holdPort()
    issuer = `http://127.0.0.1:${held.port}`
    const tenants = []
    for (const [id, instance] of [['alpha', alpha], ['beta', beta]] as const) {
      const registered = await fixtureFetch(`${instance.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Synthetic shared gateway', redirect_uris: [`${issuer}/upstream/callback`] }) })
      expect(registered.status).toBe(201)
      const registration = await registered.json() as { client_id: string }
      tenants.push({ id, displayName: `tenant-${id}`, origin: instance.origin, issuer: instance.origin, resource: instance.resource, mcpUrl: instance.transportUrl, enabled: true, allowPrivateNetwork: true, protocolVersions: ['2026-07-28', '2025-11-25'], catalogVersion: 'canonry-readonly-v1', upstreamClientId: registration.client_id })
    }
    config = gatewayConfigSchema.parse({ issuer, development: true, port: held.port, databasePath: join(directory, 'gateway.sqlite'), clients: [
      { client_id: clientId, client_name: 'Integration client', redirect_uris: [callback] },
      { client_id: otherClientId, client_name: 'Independent integration client', redirect_uris: [callback] },
    ], tenants, rateLimitPerMinute: 10_000 })
    await listen()
  }, 120_000)
  afterAll(async () => {
    if (gateway) await gateway.close()
    held?.close()
    await beta?.close()
    await alpha?.close()
    if (directory) rmSync(directory, { recursive: true, force: true })
  }, 30_000)
}
