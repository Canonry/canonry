import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { ApiClient } from '../src/client.js'

import { request, INIT, MCP_ACCEPT, mintAccessToken, routeMcpClientToListener, buildServer, initRequest, toolsFor, type Built } from './mcp-http-fixture.js'

it('accepts explicit research consent without granting unrelated mutations', async () => {
  const built = await buildServer(true)
  onTestFinished(built.cleanup)
  const token = await mintAccessToken(built, { scope: 'read research.run offline_access' })
  const tools = await toolsFor(built, '/api/v1/mcp', token)
  expect(built.sessionKeys()).toEqual([{ scopes: ['read', 'research.run'], revokedAt: null }])
  expect(tools).toContain('canonry_research_run_start')
  expect(tools).toContain('canonry_research_batch_start')
  expect(tools).not.toContain('canonry_measurement_query_template_upsert')
  const storedTools = await toolsFor(built, '/api/v1/mcp/readonly', token)
  expect(storedTools).not.toContain('canonry_research_run_start')
  expect(storedTools).not.toContain('canonry_research_batch_start')
  expect(built.sessionKeys().at(-1)).toEqual({ scopes: ['read'], revokedAt: null })
})

describe('MCP over OAuth', () => {
  let built: Built

  beforeEach(async () => {
    built = await buildServer()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await built.cleanup()
  })

  it('accepts Webflow image arguments above the ordinary HTTP envelope limit', async () => {
    routeMcpClientToListener(built)
    const asset = {
      id: '660d907ab9e91e3e9f56385e', siteId: '6258612d1ee792848f805dcf', fileName: 'photo.png',
      hostedUrl: 'https://cdn.prod.website-files.com/example/photo.png', format: 'png' as const,
      mimeType: 'image/png' as const, size: 1024 * 1024, width: 1, height: 1, libraryAlt: null,
      libraryAltState: 'missing' as const, variants: [], folderId: null, md5: 'fixture', verifiedAt: '2026-11-06T10:42:00.000Z',
    }
    const upload = vi.spyOn(ApiClient.prototype, 'uploadWebflowAsset').mockResolvedValue(asset)
    const transport = new StreamableHTTPClientTransport(new URL(built.origin + '/api/v1/mcp'), {
      requestInit: { headers: { authorization: `Bearer ${built.wildcardKey}` } },
    })
    const client = new Client({ name: 'webflow-large-image', version: '1' })
    try {
      await client.connect(transport)
      const dataBase64 = Buffer.alloc(1024 * 1024).toString('base64')
      const result = await client.callTool({
        name: 'canonry_webflow_upload_asset', arguments: { project: 'demo', fileName: 'photo.png', dataBase64 },
      })
      expect(result.structuredContent).toEqual(asset)
      expect(upload).toHaveBeenCalledExactlyOnceWith('demo', { fileName: 'photo.png', dataBase64 })
    } finally {
      await client.close()
    }
  })

  it.each(['/mcp', '/mcp/x/wordpress'])('accepts a 10 MiB WordPress image through %s', async path => {
    routeMcpClientToListener(built)
    const media = { id: 1964, sourceUrl: 'https://example.com/uploads/photo.jpg', mimeType: 'image/jpeg' }
    const upload = vi.spyOn(ApiClient.prototype, 'wordpressUploadMedia').mockResolvedValue(media)
    const transport = new StreamableHTTPClientTransport(new URL(built.origin + '/api/v1' + path), {
      requestInit: { headers: { authorization: `Bearer ${built.wildcardKey}` } },
    })
    const client = new Client({ name: 'wordpress-large-image', version: '1' })
    try {
      await client.connect(transport)
      const image = Buffer.alloc(10 * 1024 * 1024)
      image.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
      const dataBase64 = image.toString('base64')
      const result = await client.callTool({
        name: 'canonry_wordpress_upload_media',
        arguments: { project: 'demo', env: 'staging', confirm: true, filename: 'photo.jpg', mimeType: media.mimeType, dataBase64 },
      })
      expect(result.structuredContent).toEqual(media)
      expect(upload.mock.calls[0]?.[1].dataBase64).toBe(dataBase64)
    } finally {
      await client.close()
    }
  })

  it('keeps Aero notes and provider details private for an admin read-only grant', async () => {
    routeMcpClientToListener(built)
    const rootHeaders = { authorization: `Bearer ${built.wildcardKey}` }
    const project = await request(built, {
      method: 'PUT', url: '/api/v1/projects/acme', headers: rootHeaders,
      payload: { displayName: 'Acme', canonicalDomain: 'acme.example.com', country: 'US', language: 'en' },
    })
    expect(project.statusCode).toBe(201)
    const note = await request(built, {
      method: 'PUT', url: '/api/v1/projects/acme/agent/memory', headers: rootHeaders,
      payload: { key: 'private-note', value: 'operator private strategy' },
    })
    expect(note.statusCode).toBe(200)

    const token = await mintAccessToken(built, { role: 'admin', scope: 'read' })
    const initialized = await initRequest(built, token)
    expect(initialized.statusCode).toBe(200)
    expect(built.sessionKeys()).toEqual([{ scopes: ['read'], revokedAt: null }])
    const headers = {
      authorization: `Bearer ${token}`, accept: MCP_ACCEPT,
      'mcp-session-id': initialized.headers['mcp-session-id']!,
    }
    const memory = await request(built, {
      method: 'POST', url: '/api/v1/mcp', headers,
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'canonry_memory_list', arguments: { project: 'acme' } } },
    })
    const frame = memory.body.split('\n').find(line => line.startsWith('data:'))
    expect(JSON.parse((frame ?? memory.body).replace(/^data:\s*/, ''))).toMatchObject({
      error: { code: -32602, message: 'Tool canonry_memory_list not found' },
    })
    expect(memory.body).not.toContain('operator private strategy')

    const doctor = await request(built, {
      method: 'POST', url: '/api/v1/mcp', headers,
      payload: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'canonry_doctor', arguments: { checks: ['config.agent-providers'] } } },
    })
    expect(doctor.body).toContain('agent-providers.restricted')
  })

  it('honors delegated viewer previews without granting plan writes or extending a read-only admin grant', async () => {
    routeMcpClientToListener(built)
    const project = 'preview-site'
    const created = await request(built, {
      method: 'PUT', url: '/api/v1/projects/' + project, headers: { authorization: `Bearer ${built.wildcardKey}` },
      payload: { displayName: 'Preview Site', canonicalDomain: 'acme.example.com', country: 'US', language: 'en' },
    })
    expect(created.statusCode).toBe(201)
    const token = await mintAccessToken(built, { role: 'viewer', scope: 'read' })
    const tools = await toolsFor(built, '/api/v1/mcp/readonly', token)
    expect(tools).toContain('canonry_measurement_plan_compile_preview')
    expect(tools).toContain('canonry_measurement_plan_diff_preview')
    expect(tools).not.toContain('canonry_measurement_plan_publish')
    const init = await initRequest(built, token)
    const plan = { schemaVersion: 1, targets: [{ stableKey: 'acme', label: 'Acme', urls: [{ kind: 'host', host: 'acme.example.com' }], aliases: [] }] }
    const response = await request(built, {
      method: 'POST', url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${token}`, accept: MCP_ACCEPT, 'mcp-session-id': init.headers['mcp-session-id']! },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'canonry_measurement_plan_compile_preview', arguments: { project, plan } } },
    })
    const frame = response.body.split('\n').find(line => line.startsWith('data:'))
    const result = JSON.parse((frame ?? response.body).replace(/^data:\s*/, ''))
    expect(result.result?.structuredContent, response.body).toMatchObject({ ok: expect.any(Boolean), checks: expect.any(Array) })
  })

  it('mints one OAuth key after invalid opening attempts and revokes it on session close', async () => {
    const token = await mintAccessToken(built)
    for (const [method, payload] of [
      ['POST', { jsonrpc: '2.0', id: 1, method: 'tools/list' }],
      ['POST', { ...INIT, params: {} }],
      ['GET', undefined],
      ['DELETE', undefined],
    ] as const) {
      const response = await request(built, {
        method, url: '/api/v1/mcp', headers: { authorization: `Bearer ${token}`, accept: MCP_ACCEPT }, payload,
      })
      expect(response.statusCode, method).toBe(400)
      expect(response.json(), method).toMatchObject({ error: { code: -32000 } })
      expect(built.sessionKeys(), method).toEqual([])
    }

    const valid = await initRequest(built, token)
    expect(valid.statusCode).toBe(200)
    const sessionId = valid.headers['mcp-session-id']!
    expect(sessionId).toBeTruthy()
    expect(built.sessionKeys()).toEqual([{ scopes: ['read'], revokedAt: null }])

    // Client DELETE bypasses server shutdown. The ephemeral key must die here.
    await request(built, {
      method: 'DELETE', url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${token}`, accept: MCP_ACCEPT, 'mcp-session-id': sessionId },
    })
    expect(built.sessionKeys()).toEqual([{ scopes: ['read'], revokedAt: expect.any(String) }])
  })

  it('revokes the temporary OAuth key when the transport refuses initialization', async () => {
    const token = await mintAccessToken(built)
    const response = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp',
      // Valid initialize body, but an unsupported transport response format.
      headers: { authorization: `Bearer ${token}`, accept: 'text/plain' },
      payload: INIT,
    })
    expect(response.statusCode).toBe(406)
    expect(built.sessionKeys().filter(key => key.revokedAt === null)).toEqual([])
  })

  it('reports availability and one canonical OAuth audience on every public segment without opening sessions', async () => {
    const health = await request(built, { method: 'GET', url: '/health' })
    expect(health.statusCode).toBe(200)
    expect(health.json()).toMatchObject({ mcp: { status: 'available' } })
    for (const segment of ['/mcp', '/mcp/readonly', '/mcp/x/gsc/readonly']) {
      const url = `/api/v1${segment}`
      const metadata = `/.well-known/oauth-protected-resource${url}`
      const unauthenticated = await request(built, { method: 'POST', url, headers: { accept: MCP_ACCEPT }, payload: INIT })
      expect(unauthenticated.statusCode, url).toBe(401)
      expect(unauthenticated.json(), url).toMatchObject({ error: { code: 'AUTH_REQUIRED' } })
      expect(unauthenticated.headers['www-authenticate']).toContain('Bearer')
      expect(unauthenticated.headers['www-authenticate']).toContain(metadata)
      const res = await request(built, { method: 'GET', url: metadata })
      expect(res.statusCode, url).toBe(200)
      expect(res.json()).toEqual({
        resource: 'https://instance.example.com/api/v1/mcp',
        authorization_servers: ['https://instance.example.com'],
        bearer_methods_supported: ['header'],
      })
    }
    expect(built.sessionKeys()).toEqual([])
  })

  it('an operator can list clients and revoking one kills its live tokens', async () => {
    // Before this existed, nothing in production ever set revoked_at: a client
    // was permanent once registered and a grant could not be withdrawn without
    // editing the database by hand.
    const token = await mintAccessToken(built)
    const adminKey = built.wildcardKey

    const listed = await request(built, {
      method: 'GET', url: '/api/v1/oauth/clients',
      headers: { authorization: `Bearer ${adminKey}` },
    })
    expect(listed.statusCode).toBe(200)
    const clients = listed.json<{ clients: { id: string; activeGrants: number; registration: string }[] }>().clients
    const mine = clients.find(c => c.id === 'test-client')
    expect(mine?.activeGrants).toBe(1)
    expect(mine?.registration).toBe('operator')

    // The token works right up until revocation.
    const before = await request(built, {
      method: 'POST', url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${token}`, accept: MCP_ACCEPT, 'content-type': 'application/json' },
      payload: INIT,
    })
    expect(before.statusCode).toBeLessThan(400)

    const revoked = await request(built, {
      method: 'DELETE', url: '/api/v1/oauth/clients/test-client',
      headers: { authorization: `Bearer ${adminKey}` },
    })
    expect(revoked.statusCode).toBe(200)
    const originalTime = revoked.json<{ revokedAt: string }>().revokedAt
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(Date.parse(originalTime) + 1_000))
    try {
      const repeated = await request(built, {
        method: 'DELETE', url: '/api/v1/oauth/clients/test-client', headers: { authorization: `Bearer ${adminKey}` },
      })
      expect(repeated.statusCode).toBe(200)
      expect(repeated.json()).toMatchObject({ revokedAt: originalTime })
      const afterList = await request(built, {
        method: 'GET', url: '/api/v1/oauth/clients', headers: { authorization: `Bearer ${adminKey}` },
      })
      expect(afterList.json<{ clients: { id: string; revokedAt: string | null }[] }>().clients.find(client => client.id === 'test-client')?.revokedAt).toBe(originalTime)
    } finally {
      vi.useRealTimers()
    }

    // Revoking the client must kill its outstanding tokens too — marking only
    // the client would leave live access tokens working until they expired.
    const after = await request(built, {
      method: 'POST', url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${token}`, accept: MCP_ACCEPT, 'content-type': 'application/json' },
      payload: INIT,
    })
    expect(after.statusCode).toBe(401)
  })

  it('refuses a wildcard scope rather than granting it', async () => {
    // `*` used to be stored verbatim and, for an admin, became the effective
    // scope — a client-controlled path to the full write catalog.
    const cookie = built.signIn('admin')
    built.registerClient('https://client.example.com/cb')
    const params = new URLSearchParams({
      response_type: 'code', client_id: 'test-client',
      redirect_uri: 'https://client.example.com/cb',
      code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', scope: '*',
    })
    const res = await request(built, {
      method: 'GET', url: `/oauth/authorize?${params.toString()}`, headers: { cookie },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json<{ error: string }>().error).toBe('invalid_scope')
  })

  it('refuses a revoked OAuth token', async () => {
    const token = await mintAccessToken(built)
    await request(built, { method: 'POST', url: '/oauth/revoke', payload: { token } })
    const res = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${token}`, accept: MCP_ACCEPT, 'content-type': 'application/json' },
      payload: INIT,
    })
    expect(res.statusCode).toBe(401)
  })
})
