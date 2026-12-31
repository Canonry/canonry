import type { RequestListener } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { gatewayConfigSchema } from '@canonry/canonry-config'
import { UserRoles } from '@canonry/canonry-contracts'
import { users } from '@canonry/canonry-db'
import { describe, expect, it } from 'vitest'
import { GatewayStore } from '../src/store.js'

import {
  fixtureFetch,
  redirect,
  rpc,
  connect,
  alpha,
  beta,
  gateway,
  config,
  issuer,
  clientId,
  otherClientId,
  secrets,
  listen,
  begin,
  approveUpstream,
  login,
  projectList,
  gatewayProfile,
  configure,
  useTwoEngineGateway,
} from './two-engine-gateway-fixture.js'

describe('gateway grants across revocations, restarts and configuration changes', () => {
  useTwoEngineGateway()

  it('revokes the upstream OAuth family after public gateway token revocation without affecting another grant', async () => {
    // Reset maintenance timing so the short propagation deadline exercises the
    // provider revocation event, not the periodic orphan-grant cleanup.
    await gateway.close()
    await listen()
    const vault = new GatewayStore(config.databasePath, secrets.vaultKey)
    try {
      const existing = new Set(vault.list('connection').map(item => item.id))
      const first = await login('alpha', alpha)
      const firstConnection = vault.list<{ tenantId: string; tokens: { access_token: string } }>('connection')
        .find(item => !existing.has(item.id) && item.value.tenantId === 'alpha')
      if (!firstConnection) throw new Error('Expected the first upstream authorization')
      existing.add(firstConnection.id)
      const independent = await login('alpha', alpha)
      const secondConnection = vault.list<{ tenantId: string; tokens: { access_token: string } }>('connection')
        .find(item => !existing.has(item.id) && item.value.tenantId === 'alpha')
      if (!secondConnection) throw new Error('Expected an independent upstream authorization')
      async function upstreamStatus(accessToken: string): Promise<number> {
        const response = await fixtureFetch(alpha.profileUrl, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(3000) })
        await response.body?.cancel()
        return response.status
      }
      expect(await upstreamStatus(firstConnection.value.tokens.access_token)).toBe(200)
      expect(await upstreamStatus(secondConnection.value.tokens.access_token)).toBe(200)
      const wrongClient = await fixtureFetch(`${issuer}/oauth/revoke`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: otherClientId, token: first.refresh_token, token_type_hint: 'refresh_token' }),
      })
      expect(wrongClient.status).toBe(200)
      await wrongClient.body?.cancel()
      expect(await upstreamStatus(firstConnection.value.tokens.access_token)).toBe(200)
      expect(await projectList(await connect(`${issuer}/mcp`, first.access_token))).toContain('tenant-alpha')
      const revoked = await fixtureFetch(`${issuer}/oauth/revoke`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, token: first.refresh_token, token_type_hint: 'refresh_token' }),
      })
      expect(revoked.status).toBe(200)
      await revoked.body?.cancel()
      const deadline = Date.now() + 3000
      let status = await upstreamStatus(firstConnection.value.tokens.access_token)
      while (status === 200 && Date.now() < deadline) {
        await delay(50)
        status = await upstreamStatus(firstConnection.value.tokens.access_token)
      }
      expect(status).toBe(401)
      expect(await upstreamStatus(secondConnection.value.tokens.access_token)).toBe(200)
      expect(await projectList(await connect(`${issuer}/mcp`, independent.access_token))).toContain('tenant-alpha')
    } finally { vault.close() }
  }, 120_000)

  it('revokes failed upstream authorizations immediately and recovers queued cleanup after restart', async () => {
    const independent = await login('alpha', alpha)
    const original = config
    try {
      for (const revocationUnavailable of [false, true]) {
        const attempt = await begin('alpha')
        const callbackUrl = await approveUpstream(attempt, alpha)
        const server = alpha.app.server
        const listeners = server.listeners('request') as RequestListener[]
        let issuedAccessToken: string | undefined
        const failedSetup: RequestListener = (req, res) => {
          const path = new URL(req.url ?? '/', alpha.origin).pathname
          if (path === new URL(alpha.profileUrl).pathname) {
            issuedAccessToken = req.headers.authorization?.replace(/^Bearer /, '')
            res.writeHead(503, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: 'synthetic_profile_outage' }))
          } else if (path === '/oauth/revoke' && revocationUnavailable) {
            req.resume()
            res.writeHead(503, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: 'synthetic_revocation_outage' }))
          } else {
            for (const listener of listeners) listener.call(server, req, res)
          }
        }
        for (const listener of listeners) server.removeListener('request', listener)
        server.on('request', failedSetup)
        try {
          const intermediate = await attempt.browser.request(callbackUrl)
          const failed = await attempt.browser.request(redirect(intermediate, callbackUrl))
          expect(failed.status).toBe(503)
          expect(await failed.json()).toMatchObject({ error: 'request_failed' })
        } finally {
          server.removeListener('request', failedSetup)
          for (const listener of listeners) server.on('request', listener)
        }
        if (!issuedAccessToken) throw new Error('Expected real token exchange before profile failure')
        const upstreamStatus = async (): Promise<number> => {
          const response = await fixtureFetch(alpha.profileUrl, { headers: { authorization: `Bearer ${issuedAccessToken}` } })
          await response.body?.cancel()
          return response.status
        }
        if (revocationUnavailable) {
          expect(await upstreamStatus()).toBe(200)
          const registration = await fixtureFetch(`${alpha.origin}/oauth/register`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ client_name: 'Replacement after failed setup', redirect_uris: [`${issuer}/upstream/callback`] }),
          })
          expect(registration.status).toBe(201)
          const replacement = await registration.json() as { client_id: string }
          await gateway.close()
          configure(gatewayConfigSchema.parse({ ...config, tenants: config.tenants.map(tenant => tenant.id === 'alpha' ? { ...tenant, upstreamClientId: replacement.client_id } : tenant) }))
          await listen()
          const deadline = Date.now() + 3000
          let status = await upstreamStatus()
          while (status === 200 && Date.now() < deadline) {
            await delay(50)
            status = await upstreamStatus()
          }
          expect(status).toBe(401)
        } else expect(await upstreamStatus()).toBe(401)
        expect(await projectList(await connect(`${issuer}/mcp`, independent.access_token))).toContain('tenant-alpha')
      }
    } finally {
      if (config !== original) {
        await gateway.close()
        configure(original)
        await listen()
      }
    }
  }, 120_000)

  it('serves modern calls without sessions and preserves legacy clients on each configured upstream protocol', async () => {
    const tokens = await login('beta', beta)
    for (const upstreamProtocol of ['2025-11-25', '2026-07-28']) {
      await gateway.close()
      configure(gatewayConfigSchema.parse({ ...config, tenants: config.tenants.map(tenant => tenant.id === 'beta' ? { ...tenant, protocolVersions: [upstreamProtocol] } : tenant) }))
      await listen()
      for (const clientProtocol of ['2025-11-25', '2026-07-28']) {
        const connection = await connect(`${issuer}/mcp`, tokens.access_token, clientProtocol)
        const projects = await projectList(connection)
        expect(projects).toContain('tenant-beta')
        expect(projects).not.toContain('tenant-alpha')
        if (clientProtocol === '2026-07-28') {
          expect(connection.sessionId).toBeUndefined()
          const listed = await rpc(connection, 'tools/list')
          expect(listed.headers.get('mcp-session-id')).toBeNull()
        } else expect(connection.sessionId).toBeTruthy()
      }
    }
  }, 120_000)

  it('refreshes an expired upstream bearer once across concurrent reads and honors upstream grant revocation', async () => {
    // Operator-side fixture access supplies the real upstream revoke credential;
    // no browser/tool response is allowed to expose this encrypted value.
    const vault = new GatewayStore(config.databasePath, secrets.vaultKey)
    try {
      const existing = new Set(vault.list('connection').map(item => item.id))
      const tokens = await login('alpha', alpha)
      const connection = await connect(`${issuer}/mcp`, tokens.access_token)
      const linked = vault.list<{ tenantId: string; tokens: { refresh_token: string } }>('connection')
        .find(item => !existing.has(item.id) && item.value.tenantId === 'alpha')
      if (!linked) throw new Error('Expected a new encrypted upstream connection')
      const upstreamClient = config.tenants.find(tenant => tenant.id === 'alpha')!.upstreamClientId!
      const countTokens = () => alpha.db.$client.prepare('SELECT COUNT(*) AS total FROM oauth_tokens WHERE client_id = ? AND kind = ?')
        .get(upstreamClient, 'refresh') as { total: number }
      const before = countTokens().total
      alpha.db.$client.prepare('UPDATE oauth_tokens SET expires_at = ? WHERE client_id = ? AND kind = ?')
        .run('2000-01-01T00:00:00.000Z', upstreamClient, 'access')
      const results = await Promise.all([projectList(connection), projectList(connection), projectList(connection)])
      for (const result of results) {
        expect(result).toContain('tenant-alpha')
        expect(result).not.toContain('tenant-beta')
      }
      expect(countTokens().total).toBe(before + 1)
      const rotated = vault.get<{ tokens: { refresh_token: string } }>('connection', linked.id)
      expect(rotated?.tokens.refresh_token === linked.value.tokens.refresh_token).toBe(false)
      const revoked = await fixtureFetch(`${alpha.origin}/oauth/revoke`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: upstreamClient, token: rotated!.tokens.refresh_token }),
      })
      expect(revoked.status).toBe(200)
      expect((await rpc(connection, 'tools/list')).status).toBe(401)
    } finally { vault.close() }
  }, 120_000)

  it('reports upstream outage and reconnects the same authorized legacy session after an instance restart', async () => {
    await gateway.close()
    configure(gatewayConfigSchema.parse({ ...config, tenants: config.tenants.map(tenant => tenant.id === 'beta' ? { ...tenant, protocolVersions: ['2025-11-25'] } : tenant) }))
    await listen()
    const tokens = await login('beta', beta)
    const connection = await connect(`${issuer}/mcp`, tokens.access_token)
    const disconnectedTokens = await login('beta', beta)
    const disconnectedSession = await connect(`${issuer}/mcp`, disconnectedTokens.access_token)
    expect(await projectList(connection)).toContain('tenant-beta')
    await beta.app.close()
    try {
      const unavailable = await rpc(connection, 'tools/list')
      expect([502, 503, 504]).toContain(unavailable.status)
      expect(unavailable.message.result).toBeUndefined()
      const disconnected = await fixtureFetch(`${issuer}/disconnect`, { method: 'POST', headers: { authorization: `Bearer ${disconnectedTokens.access_token}` } })
      expect(disconnected.status).toBe(200)
      expect((await rpc(disconnectedSession, 'tools/list')).status).toBe(401)
    } finally { await beta.restart() }
    const restoredProjects = await projectList(connection)
    expect(restoredProjects).toContain('tenant-beta')
    expect(restoredProjects).not.toContain('tenant-alpha')
    expect((await rpc(disconnectedSession, 'tools/list')).status).toBe(401)
  }, 120_000)

  it('keeps existing upstream refresh grants bound to their original registered client', async () => {
    const tokens = await login('alpha', alpha)
    const original = config
    const oldClient = config.tenants.find(tenant => tenant.id === 'alpha')!.upstreamClientId!
    const registration = await fixtureFetch(`${alpha.origin}/oauth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Replacement synthetic gateway client', redirect_uris: [`${issuer}/upstream/callback`] }),
    })
    expect(registration.status).toBe(201)
    const replacement = await registration.json() as { client_id: string }
    await gateway.close()
    configure(gatewayConfigSchema.parse({ ...config, tenants: config.tenants.map(tenant => tenant.id === 'alpha' ? { ...tenant, upstreamClientId: replacement.client_id } : tenant) }))
    await listen()
    try {
      alpha.db.$client.prepare('UPDATE oauth_tokens SET expires_at = ? WHERE client_id = ? AND kind = ?')
        .run('2000-01-01T00:00:00.000Z', oldClient, 'access')
      const connection = await connect(`${issuer}/mcp`, tokens.access_token)
      expect(await projectList(connection)).toContain('tenant-alpha')
    } finally {
      await gateway.close()
      configure(original)
      await listen()
    }
  }, 120_000)

  it('persists grants through gateway restart, requires legacy reinitialization, and enforces tenant suspension', async () => {
    const tokens = await login('alpha', alpha)
    const old = await connect(`${issuer}/mcp`, tokens.access_token)
    const identity = await gatewayProfile(old)
    await gateway.close()
    const original = config
    configure({ ...config, offerSharedActions: true })
    await listen()
    expect((await rpc(old, 'tools/list')).status).toBe(404)
    const resumed = await connect(`${issuer}/mcp`, tokens.access_token)
    expect(await projectList(resumed)).toContain('tenant-alpha')
    expect((await gatewayProfile(resumed)).id).toBe(identity.id)
    await gateway.close()
    configure(gatewayConfigSchema.parse({ ...original, tenants: original.tenants.map(tenant => tenant.id === 'alpha' ? { ...tenant, enabled: false } : tenant) }))
    await listen()
    expect((await rpc({ ...old, sessionId: undefined }, 'initialize', { protocolVersion: old.protocol, capabilities: {}, clientInfo: { name: 'suspended', version: '1' } })).status).toBe(403)
    await gateway.close()
    configure(gatewayConfigSchema.parse({ ...config, tenants: config.tenants.map(tenant => ({ ...tenant, enabled: true })) }))
    await listen()
  }, 120_000)

  it('rechecks current user identity and authority after role changes and deletion', async () => {
    // Only delete a test-owned user. Keep equal IDs across tenants without
    // invalidating the shared alpha browser session for the next grant.
    const temporary = { id: beta.user.id, name: 'Temporary admin', password: alpha.user.password }
    const credential = alpha.db.$client.prepare('SELECT password_hash FROM users WHERE id = ?').get(alpha.user.id) as { password_hash: string }
    alpha.db.insert(users).values({
      id: temporary.id, name: temporary.name, nameKey: temporary.name.toLowerCase(),
      passwordHash: credential.password_hash, role: UserRoles.admin, createdAt: new Date().toISOString(),
    }).run()
    const otherTenantTokens = await login('beta', beta)
    const otherTenant = await connect(`${issuer}/mcp`, otherTenantTokens.access_token)
    const tokens = await login('alpha', alpha, temporary)
    const connection = await connect(`${issuer}/mcp`, tokens.access_token)
    const identity = await gatewayProfile(connection)
    expect(await projectList(connection)).toContain('tenant-alpha')
    alpha.db.$client.prepare('UPDATE users SET role = ?, name = ? WHERE id = ?').run(UserRoles.viewer, 'Updated synthetic reader', temporary.id)
    const profile = await rpc(connection, 'tools/call', { name: 'canonry_mcp_profile', arguments: {} })
    expect(JSON.stringify(profile.message.result)).toContain('Updated synthetic reader')
    const updatedIdentity = await gatewayProfile(connection)
    expect(updatedIdentity.id).toBe(identity.id)
    expect(updatedIdentity.name).toBe('Updated synthetic reader')
    expect((await rpc(connection, 'tools/call', { name: 'canonry_provider_settings_update', arguments: {} })).message.error?.code).toBe(-32602)
    expect(await projectList(connection)).toContain('tenant-alpha')
    alpha.db.$client.prepare('DELETE FROM users WHERE id = ?').run(temporary.id)
    const response = await rpc(connection, 'tools/list')
    expect([400, 401, 403]).toContain(response.status)
    expect(response.message.result).toBeUndefined()
    expect(await projectList(otherTenant)).toContain('tenant-beta')
  }, 120_000)
})
