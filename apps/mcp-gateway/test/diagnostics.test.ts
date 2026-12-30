import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { toNodeHandler } from '@modelcontextprotocol/node'
import { createMcpHandler, Server } from '@modelcontextprotocol/server'
import { gatewayConfigSchema } from '@canonry/canonry-config'
import Database from 'better-sqlite3'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { holdPort } from '../../../packages/canonry/test/helpers/hold-port.js'
import { createGateway, type GatewayAuditEvent } from '../src/server.js'
import { GatewayStore } from '../src/store.js'

const cleanups: Array<() => Promise<void>> = []
const sensitive = {
  access: 'diagnostic-private-access-bearer', refresh: 'diagnostic-private-refresh-bearer',
  cookie: 'diagnostic-private-cookie', query: 'diagnostic-private-query', body: 'diagnostic-private-upstream-body',
  verifier: 'diagnostic-private-pkce-verifier-that-is-long-enough', code: 'diagnostic-private-authorization-code',
}
type Failure = 'discovery' | 'token' | 'profile' | 'revocation'

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(value))
}

/** HTTP policy fixture. Only the OAuth and transport boundaries are simulated. */
async function fixture(failure?: Failure, pendingRevocation = false, enabled = false) {
  const actionPath = '/mcp/registered-diagnostic-tenant/actions'
  let write = false
  let shared = false
  let actionTenant: string | undefined = 'registered-diagnostic-tenant'
  const upstreamCalls: string[] = []
  let authorized = true
  let expired = false
  let actionToken = sensitive.access + '-action'
  let pendingRefresh: (() => void) | undefined
  let pendingRevoke: (() => void) | undefined
  let overlap = false
  let refreshed = 0
  let unexpectedScope = false
  let profilesUntilRevocation = 0
  let issued = 0
  const revoked: string[] = []
  const actions = createMcpHandler(() => {
    const server = new Server({ name: 'fixture', version: '1' }, { capabilities: { tools: {} } })
    server.setRequestHandler('tools/list', () => ({
      tools: [{ name: 'save', annotations: { readOnlyHint: false, destructiveHint: true }, inputSchema: { type: 'object' } }],
    }))
    server.setRequestHandler('tools/call', request => {
      upstreamCalls.push(request.params.name)
      return { content: [{ type: 'text', text: 'saved' }] }
    })
    return server
  })
  cleanups.push(() => actions.close())
  let upstreamOrigin = ''
  const upstream = createServer((req, res) => {
    const path = new URL(req.url ?? '/', upstreamOrigin).pathname
    if (path.startsWith('/.well-known/oauth-protected-resource')) {
      json(res, 200, failure === 'discovery' ? { unexpected: sensitive.body } : {
        resource: `${upstreamOrigin}/api/v1/mcp`, authorization_servers: [upstreamOrigin],
      })
    } else if (path === '/.well-known/oauth-authorization-server') {
      json(res, 200, { issuer: upstreamOrigin, authorization_endpoint: `${upstreamOrigin}/oauth/authorize`,
        token_endpoint: `${upstreamOrigin}/oauth/token`, revocation_endpoint: `${upstreamOrigin}/oauth/revoke`,
        authorization_response_iss_parameter_supported: true })
    } else if (path === '/oauth/token') {
      req.resume()
      if (expired) {
        expired = false
        actionToken = sensitive.access + '-' + (++refreshed)
      }
      const issue = () => json(res, 200, failure === 'token' ? { unexpected: sensitive.body } : {
        access_token: write ? actionToken : sensitive.access, refresh_token: sensitive.refresh + ++issued, token_type: 'Bearer', expires_in: 600,
        scope: unexpectedScope ? 'read write research.run' : write ? 'read write offline_access' : 'read offline_access',
      })
      if (overlap) pendingRefresh = issue
      else issue()
    } else if (path === '/api/v1/mcp/profile') {
      const actionProfile = req.headers.authorization === 'Bearer ' + actionToken
      if (actionProfile && profilesUntilRevocation > 0 && --profilesUntilRevocation === 0) {
        // Refresh replay invalidates the outer grant without disconnecting the upstream row.
        const vault = new GatewayStore(databasePath, secrets.vaultKey)
        try {
          const [grant] = vault.list('oidc:Grant')
          vault.delete('oidc:Grant', grant!.id)
        } finally { vault.close() }
      }
      if (expired && actionProfile) { json(res, 401, {}); return }
      json(res, 200, failure === 'profile' ? { unexpected: sensitive.body } : {
        ...(actionProfile ? { actionTenant } : {}),
        userId: 'diagnostic-user', displayName: 'Diagnostic user', scopes: authorized && actionProfile ? ['read', 'write'] : ['read'],
        instance: { issuer: upstreamOrigin, resource: `${upstreamOrigin}/api/v1/mcp` },
      })
    } else if (path === '/oauth/revoke') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => { body += chunk })
      req.on('end', () => {
        revoked.push(new URLSearchParams(body).get('token') ?? '')
        if (overlap && revoked.length === 1) pendingRevoke = () => json(res, 200, {})
        else json(res, overlap || failure === 'revocation' ? 503 : 200, { detail: sensitive.body })
      })
    } else if (path === '/api/v1/mcp/actions' && req.headers.authorization === 'Bearer ' + actionToken) {
      void toNodeHandler(actions)(req, res)
    } else json(res, 404, {})
  })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const upstreamAddress = upstream.address()
  if (!upstreamAddress || typeof upstreamAddress === 'string') throw new Error('Missing upstream listener')
  upstreamOrigin = `http://127.0.0.1:${upstreamAddress.port}`
  cleanups.push(async () => { await new Promise<void>(resolve => { upstream.close(() => resolve()); upstream.closeAllConnections() }) })

  const held = await holdPort()
  cleanups.push(async () => { held.close() })
  const issuer = `http://127.0.0.1:${held.port}`
  const directory = mkdtempSync(join(tmpdir(), 'canonry-gateway-diagnostics-'))
  const databasePath = join(directory, 'gateway.sqlite')
  const secrets = { vaultKey: randomBytes(32), cookieKeys: [randomBytes(32).toString('hex')] }
  const config = gatewayConfigSchema.parse({
    issuer, port: held.port, development: true, databasePath, offerSharedActions: enabled,
    clients: [{ client_id: 'diagnostic-client', client_name: 'Diagnostic client', redirect_uris: ['http://127.0.0.1:47001/callback'] }],
    tenants: [{ id: 'registered-diagnostic-tenant', displayName: 'Diagnostic workspace', origin: upstreamOrigin, issuer: upstreamOrigin,
      resource: `${upstreamOrigin}/api/v1/mcp`, mcpUrl: `${upstreamOrigin}/api/v1/mcp/readonly`, enabled: true,
      ...(enabled ? { actions: { mcpUrl: upstreamOrigin + '/api/v1/mcp/actions', catalogVersion: 'canonry-actions-v1' } } : {}),
      allowPrivateNetwork: true, protocolVersions: enabled ? ['2026-07-28', '2025-11-25'] : ['2025-11-25'], catalogVersion: 'canonry-readonly-v1', upstreamClientId: 'diagnostic-upstream-client' }],
  })
  if (pendingRevocation) {
    const vault = new GatewayStore(databasePath, secrets.vaultKey)
    try {
      vault.put('pending-authorization', 'diagnostic-private-pending-state', {
        tenantId: config.tenants[0]!.id, upstreamClientId: 'diagnostic-upstream-client',
        discovery: { issuer: upstreamOrigin, authorization_endpoint: `${upstreamOrigin}/oauth/authorize`,
          token_endpoint: `${upstreamOrigin}/oauth/token`, revocation_endpoint: `${upstreamOrigin}/oauth/revoke` },
        tokens: { access_token: sensitive.access, refresh_token: sensitive.refresh },
      })
    } finally { vault.close() }
  }
  const events: GatewayAuditEvent[] = []
  let gateway = createGateway(config, secrets, event => events.push(event))
  async function restart(offerSharedActions: boolean) {
    await gateway.close()
    gateway = createGateway({ ...config, offerSharedActions }, secrets, event => events.push(event))
    held.server = gateway.server
    await new Promise<void>(resolve => gateway.server.listen(0, '127.0.0.1', resolve))
  }
  held.server = gateway.server
  await new Promise<void>(resolve => gateway.server.listen(0, '127.0.0.1', resolve))
  cleanups.push(async () => { await gateway.close(); rmSync(directory, { recursive: true, force: true }) })
  const cookies = new Map<string, string>()
  async function request(path: string, init: RequestInit = {}) {
    const headers = new Headers({ connection: 'close', cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; ') })
    new Headers(init.headers).forEach((value, key) => headers.set(key, value))
    const response = await fetch(`${issuer}${path}`, { ...init, headers, redirect: 'manual' })
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';')[0]!
      const index = pair.indexOf('=')
      cookies.set(pair.slice(0, index), pair.slice(index + 1))
    }
    return response
  }
  const resource = () => issuer + (write && !shared ? actionPath : '/mcp')
  async function authorize() {
    const query = new URLSearchParams({ client_id: 'diagnostic-client', redirect_uri: 'http://127.0.0.1:47001/callback',
      response_type: 'code', scope: write || shared ? 'read write offline_access' : 'read offline_access', resource: resource(), state: sensitive.query,
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(sensitive.verifier).digest('base64url') })
    const response = await request(`/oauth/authorize?${query}`)
    expect(response.status).toBe(303)
    await response.body?.cancel()
    return new URL(response.headers.get('location')!, issuer).pathname
  }
  async function selectWorkspace(actions = false, sharedChoice = false) {
    write = actions
    shared = sharedChoice
    const path = await authorize()
    const page = await request(path)
    expect(page.status).toBe(200)
    const consent = await page.text()
    if (shared) {
      const box = JSDOM.fragment(consent).querySelector('input[type=checkbox][name=changes][value=yes]')
      expect(box?.hasAttribute('checked')).toBe(false)
    } else if (write) {
      expect(consent).toContain('Approve read and write access')
      expect(consent).not.toContain('read-only access')
    }
    const csrf = /name="csrf" value="([^"]+)"/.exec(consent)?.[1]
    if (!csrf) throw new Error('Missing consent CSRF')
    const submit = (changes: boolean) => request(`${path}/start`, { method: 'POST', headers: { origin: issuer, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrf, tenant: config.tenants[0]!.id, approve: 'yes', ...(changes ? { changes: 'yes' } : {}) }) })
    const response = await submit(shared && write)
    if (shared) {
      const altered = await submit(!write)
      expect(altered.status).toBe(403)
      await altered.body?.cancel()
    }
    return response
  }
  async function completeUpstream(response: Response) {
    expect(response.status).toBe(200)
    const content = JSDOM.fragment(await response.text()).querySelector('meta[http-equiv="refresh"]')?.getAttribute('content')
    if (!content) throw new Error('Missing upstream authorization handoff')
    const authorization = new URL(content.replace(/^0;\s*url=/i, ''))
    expect(authorization.searchParams.get('scope')).toBe(write ? 'read write offline_access' : 'read offline_access')
    const callback = `/upstream/callback?${new URLSearchParams({ state: authorization.searchParams.get('state')!, code: sensitive.code, iss: upstreamOrigin })}`
    const redirect = await request(callback)
    expect(redirect.status).toBe(303)
    await redirect.body?.cancel()
    const location = new URL(redirect.headers.get('location')!, issuer)
    return request(`${location.pathname}${location.search}`)
  }
  type Tokens = { access_token: string; refresh_token: string; scope: string }
  async function tokens(actions = false, sharedChoice = false): Promise<Tokens> {
    let response = await completeUpstream(await selectWorkspace(actions, sharedChoice))
    for (let hops = 0; hops < 8; hops++) {
      expect(response.status).toBe(303)
      const next = new URL(response.headers.get('location')!, issuer)
      await response.body?.cancel()
      if (next.origin !== issuer) {
        expect(next.searchParams.get('error')).toBeNull()
        const token = await request('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: 'diagnostic-client', redirect_uri: 'http://127.0.0.1:47001/callback',
            grant_type: 'authorization_code', code: next.searchParams.get('code')!, code_verifier: sensitive.verifier, resource: resource() }) })
        expect(token.status).toBe(200)
        return await token.json() as Tokens
      }
      response = await request(`${next.pathname}${next.search}`)
    }
    throw new Error('Authorization redirect limit exceeded')
  }
  return {
    request, authorize, actionPath, upstreamCalls, selectWorkspace, completeUpstream, tokens, events, databasePath, issuer, upstreamOrigin, restart,
    login: async (actions = false) => (await tokens(actions)).access_token,
    reportTenant: (id?: string) => { actionTenant = id },
    revokeDuringFinalProfile: () => { profilesUntilRevocation = 2 },
    overlapRefresh: () => { overlap = true; expired = true },
    resumeRefresh: () => pendingRefresh,
    resumeRevoke: () => pendingRevoke,
    pendingTokens() {
      const vault = new GatewayStore(databasePath, secrets.vaultKey)
      try { return vault.list<{ tokens: { refresh_token: string } }>('revocation').map(item => item.value.tokens.refresh_token) }
      finally { vault.close() }
    },
    revoked, rejectScope: (reject: boolean) => { unexpectedScope = reject },
    loseAuthority: () => { authorized = false }, expireAccess: () => { expired = true }, rotations: () => refreshed,
  }
}

function expectSanitized(events: GatewayAuditEvent[], origins: string[]): void {
  const serialized = JSON.stringify(events)
  for (const value of [...Object.values(sensitive), ...origins]) expect(serialized).not.toContain(value)
  for (const event of events) expect(Object.keys(event).sort()).toEqual(
    ['event', 'status', 'durationMs', 'method', ...(event.code ? ['code', 'errorClass'] : []), ...(event.tenantId ? ['tenantId'] : [])].sort(),
  )
}

describe('gateway sanitized diagnostics', () => {
  it('distinguishes a rejected request from an unexpected storage failure without exposing request values', async () => {
    const built = await fixture()
    const rejected = await built.request(`/mcp?secret=${sensitive.query}`, { method: 'POST',
      headers: { authorization: `Bearer ${sensitive.access}`, cookie: sensitive.cookie, 'x-canonry-tenant': sensitive.body }, body: sensitive.verifier })
    expect(rejected.status).toBe(401)
    await rejected.body?.cancel()
    expect(built.events.at(-1)).toMatchObject({ event: 'gateway_request', status: 401, errorClass: 'request', code: 'request_rejected' })
    expect(built.events.at(-1)?.tenantId).toBeUndefined()
    const interaction = await built.authorize()
    const raw = new Database(built.databasePath)
    try { raw.prepare("UPDATE gateway_records SET payload = ? WHERE kind = 'oidc:Interaction'").run(Buffer.from(sensitive.body)) }
    finally { raw.close() }
    const failed = await built.request(interaction)
    expect(failed.status).toBe(500)
    expect(await failed.json()).toEqual({ error: 'request_failed' })
    expect(built.events.at(-1)).toMatchObject({ event: 'gateway_request', status: 500, errorClass: 'internal', code: 'internal_error' })
    expectSanitized(built.events, [built.issuer, built.upstreamOrigin])
  })

  it('records provider-handled server errors once instead of treating them as client input failures', async () => {
    const built = await fixture()
    const raw = new Database(built.databasePath)
    try { raw.exec('DROP TABLE gateway_records') } finally { raw.close() }
    const response = await built.request(`/oauth/authorize?client_id=diagnostic-client&response_type=code&redirect_uri=${encodeURIComponent('http://127.0.0.1:47001/callback')}&scope=read&code_challenge_method=S256&code_challenge=${createHash('sha256').update(sensitive.verifier).digest('base64url')}`)
    expect(response.status).toBe(500)
    await response.body?.cancel()
    expect(built.events).toHaveLength(1)
    expect(built.events[0]).toMatchObject({ event: 'gateway_request', status: 500, errorClass: 'oauth', code: 'oidc_server_error' })
    expectSanitized(built.events, [built.issuer, built.upstreamOrigin])
  })

  it.each(['discovery', 'token', 'profile'] as const)('reports invalid upstream %s as 502 with only its registered tenant identity', async failure => {
    const built = await fixture(failure)
    let response = await built.selectWorkspace()
    if (failure !== 'discovery') response = await built.completeUpstream(response)
    expect(response.status).toBe(502)
    await response.body?.cancel()
    expect(built.events.at(-1)).toMatchObject({ event: 'gateway_request', status: 502, errorClass: 'upstream', code: 'invalid_upstream_response', tenantId: 'registered-diagnostic-tenant' })
    expectSanitized(built.events, [built.issuer, built.upstreamOrigin])
  })

  it('requires new consent for a separate action audience and checks current upstream permission', async () => {
    const built = await fixture(undefined, false, true)
    built.rejectScope(true)
    const excessive = await built.completeUpstream(await built.selectWorkspace())
    expect(excessive.status).toBe(403)
    await excessive.body?.cancel()
    expect(built.revoked).toEqual([sensitive.refresh + '1'])
    built.rejectScope(false)
    const read = await built.login()
    const action = await built.login(true)
    const invoke = async (token: string, path: string) => {
      const response = await built.request(path, { method: 'POST', headers: {
        authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } } }) })
      if (path === built.actionPath && response.status === 401) {
        expect(response.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${built.issuer}/.well-known/oauth-protected-resource${path}", scope="read write offline_access"`)
      }
      await response.body?.cancel()
      return response.status
    }
    expect(await invoke(read, built.actionPath)).toBe(401)
    expect(await invoke(action, '/mcp')).toBe(401)
    expect(built.upstreamCalls).toEqual([])
    const peer = new Client({ name: 'fixture', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } })
    cleanups.push(() => peer.close())
    await peer.connect(new StreamableHTTPClientTransport(new URL(built.actionPath, built.issuer), {
      requestInit: { headers: { authorization: 'Bearer ' + action } },
    }))
    built.expireAccess()
    expect(await peer.callTool({ name: 'save' })).toMatchObject({ content: [{ text: 'saved' }] })
    expect(built.rotations()).toBe(1)
    built.loseAuthority()
    expect(await invoke(action, built.actionPath)).toBe(403)
    built.rejectScope(true)
    built.expireAccess()
    expect(await invoke(action, built.actionPath)).toBe(403)
    expect(built.revoked).toEqual([sensitive.refresh + '1', sensitive.refresh + '5'])
    expect(await invoke(action, built.actionPath)).toBe(401)
    expect(built.upstreamCalls).toEqual(['save'])
    expectSanitized(built.events, [built.issuer, built.upstreamOrigin, read, action])
  })

  it('keeps shared read grants independent when a new sign-in opts into writes on the same URL', async () => {
    const built = await fixture(undefined, false, true)
    const resource = built.issuer + '/mcp'
    const challenge = await built.request('/mcp')
    expect(challenge.status).toBe(401)
    expect(challenge.headers.get('www-authenticate')).toContain('scope="read write offline_access"')
    await challenge.body?.cancel()
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      expect(await (await built.request(path)).json()).toMatchObject({ resource, scopes_supported: ['read', 'write', 'offline_access'] })
    }
    const original = await built.tokens()
    const declined = await built.tokens(false, true)
    const allowed = await built.tokens(true, true)
    const refresh = (refresh_token: string, scope?: string) => built.request('/oauth/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: 'diagnostic-client', resource, refresh_token, ...(scope ? { scope } : {}) }),
    })
    for (const existing of [original, declined]) {
      expect(existing.scope.split(' ')).not.toContain('write')
      const escalation = await refresh(existing.refresh_token, 'read write')
      expect(await escalation.json()).toMatchObject({ error: 'invalid_scope' })
      const rotated = await refresh(existing.refresh_token)
      expect(rotated.status).toBe(200)
      const read = await rotated.json() as typeof original
      expect(read.scope.split(' ')).not.toContain('write')
      const denied = await built.request(built.actionPath, { headers: { authorization: 'Bearer ' + read.access_token } })
      expect(denied.status).toBe(401)
      await denied.body?.cancel()
    }
    expect(allowed.scope.split(' ')).toContain('write')
    const partial = await refresh(allowed.refresh_token, 'read')
    expect(partial.status).toBe(400)
    expect(await partial.json()).toMatchObject({ error: 'invalid_scope' })
    const rotated = await refresh(allowed.refresh_token)
    expect(rotated.status).toBe(200)
    const action = await rotated.json() as typeof allowed
    expect(action.scope.split(' ')).toContain('write')
    const headers = { authorization: 'Bearer ' + action.access_token }
    const wrong = await built.request(built.actionPath, { headers })
    expect(wrong.status).toBe(401)
    await wrong.body?.cancel()
    const peer = new Client({ name: 'fixture', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } })
    cleanups.push(() => peer.close())
    // The gateway restarts below, so this client must leave no open connection for a later request to reuse.
    await peer.connect(new StreamableHTTPClientTransport(new URL(resource), { requestInit: { headers: { ...headers, connection: 'close' } } }))
    expect(await peer.callTool({ name: 'save' })).toMatchObject({ content: [{ text: 'saved' }] })
    await built.restart(false)
    const suspended = await built.request('/mcp', { headers })
    expect(suspended.status).toBe(403)
    await suspended.body?.cancel()
    const disconnected = await built.request('/disconnect', { method: 'POST', headers })
    expect(disconnected.status).toBe(200)
    await disconnected.body?.cancel()
    await built.restart(true)
    const revoked = await built.request('/mcp', { headers })
    expect(revoked.status).toBe(401)
    await revoked.body?.cancel()
    expect(built.upstreamCalls).toEqual(['save'])
  })

  it('blocks dispatch when the outer grant disappears during the final upstream profile check', async () => {
    const built = await fixture(undefined, false, true)
    const action = await built.login(true)
    const peer = new Client({ name: 'fixture', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } })
    cleanups.push(() => peer.close())
    await peer.connect(new StreamableHTTPClientTransport(new URL(built.actionPath, built.issuer), {
      requestInit: { headers: { authorization: 'Bearer ' + action } },
    }))
    built.revokeDuringFinalProfile()
    await expect(peer.callTool({ name: 'save' })).rejects.toThrow()
    expect(built.upstreamCalls).toEqual([])
    expect((await built.request(built.actionPath, { headers: { authorization: 'Bearer ' + action } })).status).toBe(401)
  })

  it('requires the exact action workspace on sign-in, each use and refresh, even for a shared upstream', async () => {
    const built = await fixture(undefined, false, true)
    const other = 'Registered-diagnostic-tenant'
    for (const claimed of [undefined, other]) {
      built.reportTenant(claimed)
      const rejected = await built.completeUpstream(await built.selectWorkspace(true))
      expect(rejected.status).toBe(403)
      await rejected.body?.cancel()
    }
    expect(built.revoked).toEqual([sensitive.refresh + '1', sensitive.refresh + '2'])
    built.reportTenant('registered-diagnostic-tenant')
    const headers = { authorization: 'Bearer ' + await built.login(true) }
    built.reportTenant(other)
    expect((await built.request(built.actionPath, { headers })).status).toBe(403)
    built.reportTenant()
    built.expireAccess()
    expect((await built.request(built.actionPath, { headers })).status).toBe(403)
    expect(built.rotations()).toBe(1)
    expect(built.upstreamCalls).toEqual([])
  })

  it('retains cleanup for a rotated token after an earlier disconnect finishes', async () => {
    const built = await fixture(undefined, false, true)
    const headers = { authorization: 'Bearer ' + await built.login(true) }
    built.overlapRefresh()
    const refresh = built.request(built.actionPath, { headers })
    await vi.waitFor(() => expect(built.resumeRefresh()).toBeDefined())
    const disconnect = built.request('/disconnect', { method: 'POST', headers })
    await vi.waitFor(() => expect(built.resumeRevoke()).toBeDefined())
    built.resumeRefresh()!()
    expect((await refresh).status).toBe(401)
    built.resumeRevoke()!()
    expect((await disconnect).status).toBe(200)
    expect(built.pendingTokens()).toEqual([sensitive.refresh + '2'])
  })

  it('records proxy rejections and malformed authenticated JSON with one sanitized event per request', async () => {
    const built = await fixture()
    const bearer = await built.login()
    built.events.length = 0
    const rejected = await built.request('/mcp', { method: 'POST', headers: {
      authorization: `Bearer ${bearer}`, 'mcp-session-id': sensitive.cookie, 'mcp-protocol-version': '2025-11-25',
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) })
    expect(rejected.status).toBe(404)
    await rejected.body?.cancel()
    expect(built.events).toHaveLength(1)
    expect(built.events[0]).toMatchObject({ event: 'gateway_request', status: 404, errorClass: 'mcp', code: 'mcp_request_failed', tenantId: 'registered-diagnostic-tenant' })
    const malformed = await built.request('/mcp', { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: `{${sensitive.body}` })
    expect(malformed.status).toBe(400)
    await malformed.body?.cancel()
    expect(built.events).toHaveLength(2)
    expect(built.events[1]).toMatchObject({ event: 'gateway_request', status: 400, errorClass: 'request', code: 'invalid_json', tenantId: 'registered-diagnostic-tenant' })
    expectSanitized(built.events, [built.issuer, built.upstreamOrigin, bearer])
  })

  it('reports failed durable revocation cleanup without exposing credentials or upstream response bodies', async () => {
    const built = await fixture('revocation', true)
    await vi.waitFor(() => expect(built.events).toHaveLength(1))
    expect(built.events[0]).toMatchObject({ event: 'gateway_background_error', status: 503, method: 'BACKGROUND',
      errorClass: 'upstream', code: 'upstream_http_error', tenantId: 'registered-diagnostic-tenant' })
    expectSanitized(built.events, [built.issuer, built.upstreamOrigin])
  })
})
