import type { RequestListener } from 'node:http'
import { measurementOverviewResponseSchema } from '@canonry/canonry-contracts'
import { describe, expect, it } from 'vitest'
import { authorizeSyntheticMcp } from '../../../packages/canonry/test/mcp-gateway-fixture.js'

import {
  fixtureFetch,
  businessResult,
  businessCatalog,
  redirect,
  rpc,
  connect,
  alpha,
  beta,
  betaSameIdUser,
  issuer,
  callback,
  begin,
  approveUpstream,
  complete,
  token,
  login,
  projectList,
  gatewayProfile,
  useTwoEngineGateway,
  type TokenPair,
} from './two-engine-gateway-fixture.js'

describe('gateway with two real isolated Canonry engines', () => {
  useTwoEngineGateway()

  it('discovers OAuth, signs in at each instance, and preserves full read-only catalog and data isolation', async () => {
    const metadata = await fixtureFetch(`${issuer}/.well-known/oauth-protected-resource/mcp`)
    expect(await metadata.json()).toMatchObject({ resource: `${issuer}/mcp`, authorization_servers: [issuer] })
    const authorizationServer = await fixtureFetch(`${issuer}/.well-known/oauth-authorization-server`)
    expect(authorizationServer.status).toBe(200)
    expect(await authorizationServer.json()).toMatchObject({ issuer, authorization_endpoint: `${issuer}/oauth/authorize`, token_endpoint: `${issuer}/oauth/token`, code_challenge_methods_supported: ['S256'] })
    const unauthorized = await fixtureFetch(`${issuer}/mcp`)
    expect(unauthorized.status).toBe(401)
    expect(unauthorized.headers.get('www-authenticate')).toContain(`${issuer}/.well-known/oauth-protected-resource/mcp`)
    const alphaTokens = await login('alpha', alpha, alpha.user)
    const betaTokens = await login('beta', beta, beta.user)
    const [a, b] = await Promise.all([connect(`${issuer}/mcp`, alphaTokens.access_token, '2026-07-28'), connect(`${issuer}/mcp`, betaTokens.access_token)])
    const [alphaIdentity, betaIdentity] = await Promise.all([gatewayProfile(a), gatewayProfile(b)])
    expect(alphaIdentity.id).not.toBe(betaIdentity.id)
    expect(alphaIdentity.id).not.toContain(alpha.user.id)
    expect(betaIdentity.id).not.toContain(beta.user.id)
    const reconnected = await login('alpha', alpha)
    expect((await gatewayProfile(await connect(`${issuer}/mcp`, reconnected.access_token))).id).toBe(alphaIdentity.id)
    const equalLocalIdTokens = await login('beta', beta, betaSameIdUser)
    const equalLocalId = await connect(`${issuer}/mcp`, equalLocalIdTokens.access_token)
    expect((await gatewayProfile(equalLocalId)).id).not.toBe(alphaIdentity.id)
    const betaLocalProfile = await rpc(equalLocalId, 'tools/call', { name: 'canonry_mcp_profile', arguments: {} })
    expect(JSON.stringify(betaLocalProfile.message.result)).toContain(alpha.user.id)
    const equalLocalProjects = await projectList(equalLocalId)
    expect(equalLocalProjects).toContain('tenant-beta')
    expect(equalLocalProjects).not.toContain('tenant-alpha')
    const [alphaProjects, betaProjects] = await Promise.all([projectList(a), projectList(b)])
    expect(alphaProjects).toContain('tenant-alpha')
    expect(alphaProjects).not.toContain('tenant-beta')
    expect(betaProjects).toContain('tenant-beta')
    expect(betaProjects).not.toContain('tenant-alpha')
    const upstreamTokens = await authorizeSyntheticMcp(alpha)
    const direct = await connect(alpha.transportUrl, upstreamTokens.access_token, '2026-07-28')
    for (const name of ['canonry_measurement_plan_get', 'canonry_measurement_setup']) {
      const params = { name, arguments: { project: 'alpha-advanced' } }
      const [expected, actual] = await Promise.all([rpc(direct, 'tools/call', params), rpc(a, 'tools/call', params)])
      expect(actual.message.result?.isError).not.toBe(true)
      expect(businessResult(actual.message.result)).toEqual(businessResult(expected.message.result))
    }
    for (const scope of [{ scope: 'property', targetKey: 'harbor' }, { scope: 'group', groupKey: 'regional' }]) {
      const params = { name: 'canonry_measurement_overview', arguments: { project: 'alpha-advanced', ...scope, provider: 'openai', queryClass: 'non-brand', compact: true, limit: 1 } }
      const [expected, actual] = await Promise.all([rpc(direct, 'tools/call', params), rpc(a, 'tools/call', params)])
      expect(actual.message.result?.isError).not.toBe(true)
      expect(businessResult(actual.message.result)).toEqual(businessResult(expected.message.result))
      const overview = measurementOverviewResponseSchema.parse(actual.message.result?.structuredContent)
      expect(overview.queryClass).toBe('non-brand')
      if (scope.scope === 'group') {
        expect(overview.properties.nextCursor).toBeTruthy()
        const next = { ...params, arguments: { ...params.arguments, cursor: overview.properties.nextCursor } }
        expect(businessResult((await rpc(a, 'tools/call', next)).message.result)).toEqual(businessResult((await rpc(direct, 'tools/call', next)).message.result))
      }
    }
    const foreignPortfolio = await rpc(b, 'tools/call', { name: 'canonry_measurement_plan_get', arguments: { project: 'alpha-advanced' } })
    expect(foreignPortfolio.message.result?.isError).toBe(true)
    let resources: Array<{ uri: string }> = []
    for (const method of ['tools/list', 'resources/list', 'resources/templates/list', 'prompts/list']) {
      const [expected, proxied] = await Promise.all([rpc(direct, method), rpc(a, method)])
      if (method === 'resources/list') resources = proxied.message.result?.resources as Array<{ uri: string }>
      if (method === 'tools/list') {
        expect(businessCatalog(proxied.message.result)).toEqual(businessCatalog(expected.message.result))
        const tools = proxied.message.result?.tools as Array<Record<string, unknown>>
        for (const tool of tools) {
          expect(tool.securitySchemes).toEqual([{ type: 'oauth2', scopes: ['read'] }])
          expect((tool._meta as Record<string, unknown>).securitySchemes).toEqual(tool.securitySchemes)
        }
        const profileTool = tools.find(tool => tool.name === 'canonry_gateway_profile')
        expect(profileTool).toBeDefined()
        expect((profileTool!._meta as Record<string, unknown>)['openai/profile']).toBe(true)
      } else expect(businessResult(proxied.message.result)).toEqual(businessResult(expected.message.result))
      expect(proxied.message.error?.code).toEqual(expected.message.error?.code)
    }
    expect(resources.length).toBeGreaterThan(0)
    const uri = resources[0]!.uri
    expect(businessResult((await rpc(a, 'resources/read', { uri })).message.result)).toEqual(businessResult((await rpc(direct, 'resources/read', { uri })).message.result))
    const unknownPrompt = { name: 'unregistered-prompt', arguments: {} }
    expect((await rpc(a, 'prompts/get', unknownPrompt)).message.error?.code).toEqual((await rpc(direct, 'prompts/get', unknownPrompt)).message.error?.code)
    const profile = await rpc(a, 'tools/call', { name: 'canonry_mcp_profile', arguments: {} })
    expect(JSON.stringify(profile.message.result)).toContain(alpha.user.id)
    expect(JSON.stringify(profile.message.result)).not.toContain(beta.user.id)
    const isolatedLegacySession = await connect(`${issuer}/mcp`, alphaTokens.access_token)
    expect((await rpc({ ...isolatedLegacySession, token: betaTokens.access_token }, 'tools/list')).status).toBe(404)
    expect((await rpc({ ...direct, token: alphaTokens.access_token }, 'tools/list')).status).toBe(401)
    expect((await rpc({ ...a, token: upstreamTokens.access_token }, 'tools/list')).status).toBe(401)
    const otherProject = await rpc(a, 'tools/call', { name: 'canonry_project_get', arguments: { project: 'tenant-beta' } })
    expect(otherProject.message.result?.isError).toBe(true)
    for (const name of ['canonry_project_upsert', 'canonry_research_run_start', 'canonry_provider_settings_update']) {
      const rejected = await rpc(a, 'tools/call', { name, arguments: { project: 'tenant-alpha' } })
      expect(rejected.message.error?.code).toBe(-32602)
    }
  }, 120_000)

  it('binds a workspace address to its workspace: its tokens work only at that address', async () => {
    const metadata = await fixtureFetch(`${issuer}/.well-known/oauth-protected-resource/mcp/alpha`)
    expect(await metadata.json()).toMatchObject({ resource: `${issuer}/mcp/alpha`, authorization_servers: [issuer] })
    const own = await login('alpha', alpha, alpha.user, true)
    const shared = await login('beta', beta)
    const projects = await projectList(await connect(`${issuer}/mcp/alpha`, own.access_token))
    expect(projects).toContain('tenant-alpha')
    expect(projects).not.toContain('tenant-beta')
    const refusals: Array<[string, string]> = [
      [`${issuer}/mcp`, own.access_token], [`${issuer}/mcp/beta`, own.access_token],
      [`${issuer}/mcp/beta`, shared.access_token], [`${issuer}/mcp/alpha`, shared.access_token],
    ]
    for (const [endpoint, bearer] of refusals) {
      const refused = await rpc({ endpoint, token: bearer, protocol: '2025-11-25' }, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'gateway-integration', version: '1.0.0' } })
      expect(refused.status, endpoint).toBe(401)
    }
    expect((await projectList(await connect(`${issuer}/mcp`, shared.access_token))).includes('tenant-beta')).toBe(true)
    const refreshed = await token({ grant_type: 'refresh_token', refresh_token: own.refresh_token }, `${issuer}/mcp/alpha`)
    expect(refreshed.status).toBe(200)
    const next = await refreshed.json() as TokenPair
    expect(await projectList(await connect(`${issuer}/mcp/alpha`, next.access_token, '2026-07-28'))).toContain('tenant-alpha')
    const disconnected = await fixtureFetch(`${issuer}/disconnect`, { method: 'POST', headers: { authorization: `Bearer ${next.access_token}` } })
    expect(disconnected.status).toBe(200)
    const after = await rpc({ endpoint: `${issuer}/mcp/alpha`, token: next.access_token, protocol: '2025-11-25' }, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'gateway-integration', version: '1.0.0' } })
    expect(after.status).toBe(401)
  })

  it('reads current instance authority once for each HTTP request across both MCP transports', async () => {
    const tokens = await login('alpha', alpha)
    let profileReads = 0
    const observe: RequestListener = req => {
      if (req.url === new URL(alpha.profileUrl).pathname) profileReads++
    }
    alpha.app.server.on('request', observe)
    try {
      for (const protocol of ['2026-07-28', '2025-11-25']) {
        const connection = await connect(`${issuer}/mcp`, tokens.access_token, protocol)
        for (let request = 0; request < 2; request++) {
          profileReads = 0
          expect(await projectList(connection)).toContain('tenant-alpha')
          expect(profileReads).toBe(1)
        }
      }
    } finally { alpha.app.server.removeListener('request', observe) }
  }, 120_000)

  it('rejects a different upstream issuer, wrong outer PKCE and callback reuse', async () => {
    const badIssuer = await begin('alpha')
    const validCallback = await approveUpstream(badIssuer, alpha)
    validCallback.searchParams.set('iss', beta.origin)
    const intermediate = await badIssuer.browser.request(validCallback)
    const rejectedIssuer = await badIssuer.browser.request(redirect(intermediate, validCallback))
    expect(rejectedIssuer.status).toBe(403)
    const attempt = await begin('alpha')
    const completedCallback = await approveUpstream(attempt, alpha)
    const code = await complete(attempt, completedCallback)
    const badPkce = await token({ grant_type: 'authorization_code', redirect_uri: callback, code, code_verifier: 'wrong-verifier-that-is-long-enough-to-be-valid-syntax' })
    expect(badPkce.status).toBe(400)
    expect(await badPkce.json()).toMatchObject({ error: 'invalid_grant' })
    expect((await attempt.browser.request(completedCallback)).status).toBe(403)
  }, 120_000)

  it('rotates refresh tokens, rejects replay, and disconnects one grant without affecting another', async () => {
    const first = await login('alpha', alpha)
    const independent = await login('beta', beta)
    const oldSession = await connect(`${issuer}/mcp`, first.access_token)
    const identity = await gatewayProfile(oldSession)
    const wrongClient = await token({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: 'unregistered-client' })
    expect(wrongClient.status).toBe(401)
    expect(await wrongClient.json()).toMatchObject({ error: 'invalid_client' })
    const refreshed = await token({ grant_type: 'refresh_token', refresh_token: first.refresh_token })
    expect(refreshed.status).toBe(200)
    const rotated = await refreshed.json() as TokenPair
    expect(rotated.refresh_token === first.refresh_token).toBe(false)
    expect((await rpc({ ...oldSession, token: rotated.access_token }, 'tools/list')).status).toBe(404)
    const current = await connect(`${issuer}/mcp`, rotated.access_token)
    expect((await gatewayProfile(current)).id).toBe(identity.id)
    expect(await projectList(current)).toContain('tenant-alpha')
    const replayed = await token({ grant_type: 'refresh_token', refresh_token: first.refresh_token })
    expect(replayed.status).toBe(400)
    expect(await replayed.json()).toMatchObject({ error: 'invalid_grant' })
    expect((await rpc(current, 'tools/list')).status).toBe(401)
    const other = await connect(`${issuer}/mcp`, independent.access_token)
    expect(await projectList(other)).toContain('tenant-beta')
    const disconnected = await fixtureFetch(`${issuer}/disconnect`, { method: 'POST', headers: { authorization: `Bearer ${independent.access_token}` } })
    expect(disconnected.status).toBe(200)
    expect((await rpc(other, 'tools/list')).status).toBe(401)
    const refreshAfterDisconnect = await token({ grant_type: 'refresh_token', refresh_token: independent.refresh_token })
    expect(refreshAfterDisconnect.status).toBe(400)
  }, 120_000)
})
