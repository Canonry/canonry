import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, oauthClients, users, type DatabaseClient } from '@canonry/canonry-db'
import { createUserSession, USER_SESSION_COOKIE_NAME } from '@canonry/canonry-api-routes'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiClient } from '../src/client.js'
import * as clientModule from '../src/client.js'
import { dispatchRegisteredCommand } from '../src/cli-dispatch.js'
import { GOOGLE_CLI_COMMANDS } from '../src/cli-commands/google.js'
import { SCHEDULE_CLI_COMMANDS } from '../src/cli-commands/schedule.js'
import type { CanonryConfig } from '../src/config.js'
import { createServer } from '../src/server.js'
import { handoffTarget } from './oauth-handoff.js'
import { canonryMcpTools, toolOperationAccess, type CanonryMcpTool } from '../src/mcp/tool-registry.js'
import { GscReportDimensions, GscReportScopes, OperationAccesses, readOnlyKeyMaySend, WEBFLOW_LIVE_READ_SCOPE } from '@canonry/canonry-contracts'

/**
 * MCP over Streamable HTTP. The properties worth pinning are the ones the
 * stdio adapter got for free and this transport does not: that the endpoint is
 * authenticated at all, that a read-only key is not refused by the method-based
 * write gate, and that a session belongs to the credential that opened it.
 */

/** Same shape as app.inject, but over the live listener. */
interface InjectLike {
  statusCode: number
  headers: Record<string, string>
  body: string
  json: <T = Record<string, unknown>>() => T
}

async function request(
  built: { origin: string },
  opts: { method: string; url: string; headers?: Record<string, string>; payload?: unknown },
): Promise<InjectLike> {
  const isForm = opts.headers?.['content-type']?.includes('x-www-form-urlencoded')
  // `inject` infers a JSON content-type from an object payload; fetch does not,
  // and Fastify cannot parse a body without one. Default it explicitly.
  const headers = { ...opts.headers }
  if (opts.payload !== undefined && typeof opts.payload === 'object' && !headers['content-type']) {
    headers['content-type'] = 'application/json'
  }
  const res = await fetch(`${built.origin}${opts.url}`, {
    method: opts.method,
    headers,
    body: opts.payload === undefined
      ? undefined
      : (isForm || typeof opts.payload === 'string' ? String(opts.payload) : JSON.stringify(opts.payload)),
    redirect: 'manual',
  })
  const body = await res.text()
  return {
    statusCode: res.status,
    headers: Object.fromEntries(res.headers.entries()),
    body,
    json: <T,>() => JSON.parse(body) as T,
  }
}

const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
}
const MCP_ACCEPT = 'application/json, text/event-stream'


const PKCE_VERIFIER = 'v'.repeat(64)

/** Drive the real authorize + token flow end to end, as a client would. */
async function mintAccessToken(
  built: Built,
  opts: { role?: 'admin' | 'viewer'; scope?: string } = {},
): Promise<string> {
  const challenge = crypto.createHash('sha256').update(PKCE_VERIFIER).digest('base64url')
  const redirectUri = 'https://client.example.com/cb'
  built.registerClient(redirectUri)
  const sessionCookie = built.signIn(opts.role ?? 'viewer')

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: 'test-client',
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: opts.scope ?? 'read',
  })
  // The GET now renders an approval page rather than minting a code: a session
  // is authentication, not consent. Approving is a separate POST carrying a
  // CSRF token bound to this person and these exact parameters.
  const consent = await request(built, {
    method: 'GET',
    url: `/oauth/authorize?${params.toString()}`,
    headers: { cookie: sessionCookie },
  })
  if (opts.scope?.includes('research.run')) expect(consent.body).toContain('research.run')
  const csrf = /name="csrf" value="([^"]+)"/.exec(consent.body)?.[1]
  if (!csrf) throw new Error(`no consent form returned: ${consent.statusCode} ${consent.body.slice(0, 120)}`)
  const approved = await request(built, {
    method: 'POST',
    url: `/oauth/authorize/consent?${params.toString()}`,
    headers: { cookie: sessionCookie, 'content-type': 'application/x-www-form-urlencoded', origin: built.origin },
    payload: new URLSearchParams({ csrf, approve: 'yes' }).toString(),
  })
  const code = handoffTarget(approved.body).searchParams.get('code')!
  const token = await request(built, {
    method: 'POST',
    url: '/oauth/token',
    payload: {
      grant_type: 'authorization_code',
      code,
      code_verifier: PKCE_VERIFIER,
      client_id: 'test-client',
      redirect_uri: redirectUri,
    },
  })
  return token.json().access_token as string
}

interface Built {
  /** Base URL of the live test listener. */
  origin: string
  app: Awaited<ReturnType<typeof createServer>>
  wildcardKey: string
  readOnlyKey: string
  operatorKey: string
  /** Register a pre-registered OAuth client; there is no DCR by design. */
  registerClient: (redirectUri: string) => void
  /** Create a real signed-in session and return its cookie header. */
  signIn: (role?: 'admin' | 'viewer') => string
  /** Ephemeral per-session api keys, for asserting they are cleaned up. */
  sessionKeys: () => { scopes: string[]; revokedAt: string | null }[]
  cleanup: () => Promise<void>
}

/** Keep both real authentication hops on this fixture's ephemeral listener. */
function routeMcpClientToListener(built: Built): void {
  const realFetch = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const original = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (original.startsWith('http://127.0.0.1:4100/')) {
      const target = original.replace('http://127.0.0.1:4100', built.origin)
      return realFetch(input instanceof Request ? new Request(target, input) : target, init)
    }
    return realFetch(input, init)
  })
}

async function buildServer(researchAllowViewers = false): Promise<Built> {
  const tmpDir = path.join(os.tmpdir(), `canonry-mcp-http-${crypto.randomUUID()}`)
  fs.mkdirSync(tmpDir, { recursive: true })
  const dbPath = path.join(tmpDir, 'test.db')
  const db: DatabaseClient = createTestDatabase(dbPath)

  const wildcardKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
  const readOnlyKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
  const operatorKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
  vi.stubEnv('CANONRY_OPERATOR_KEY_IDS', 'operator-fixture')
  for (const [raw, scopes, name] of [[wildcardKey, ['*'], 'root'], [readOnlyKey, ['read'], 'reader'], [operatorKey, ['logs.read'], 'operator-fixture']] as const) {
    db.insert(apiKeys).values({
      id: name,
      name,
      keyHash: crypto.createHash('sha256').update(raw).digest('hex'),
      keyPrefix: raw.slice(0, 9),
      scopes: [...scopes],
      createdAt: new Date().toISOString(),
    }).run()
  }

  const config: CanonryConfig = {
    apiUrl: 'http://127.0.0.1:4100',
    database: dbPath,
    apiKey: wildcardKey,
    publicUrl: 'https://instance.example.com',
    google: { clientId: 'fixture-google-client', clientSecret: 'fixture-google-secret' },
    providers: {},
    research: { allowViewers: researchAllowViewers, viewerDailyRunLimit: 20 },
  }
  const app = await createServer({ config, db, logger: false })
  // A REAL listener, not app.inject().
  //
  // The MCP transport hands the request to @hono/node-server, which arms a
  // response timeout and force-closes the socket when it fires. light-my-request
  // fakes the socket with an EventEmitter that has no destroySoon, so every
  // injected request raised an unhandled TypeError after the test finished —
  // enough to fail the run with every assertion green.
  //
  // Binding a port is also the more faithful test: this transport streams and
  // holds sessions across requests, which is precisely what an injection
  // harness models least well.
  await app.listen({ port: 0, host: '127.0.0.1' })
  const address = app.server.address()
  const origin = typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : ''
  return {
    app,
    origin,
    wildcardKey,
    readOnlyKey,
    operatorKey,
    sessionKeys: () => db.select().from(apiKeys).all()
      .filter(k => k.name.startsWith('mcp-session:'))
      .map(k => ({ scopes: k.scopes, revokedAt: k.revokedAt })),
    registerClient: (redirectUri: string) => {
      db.insert(oauthClients).values({
        id: 'test-client',
        name: 'Test client',
        secretHash: null,
        redirectUris: [redirectUri],
        createdAt: new Date().toISOString(),
      }).run()
    },
    signIn: (role: 'admin' | 'viewer' = 'viewer') => {
      const userId = crypto.randomUUID()
      db.insert(users).values({
        id: userId, name: `u-${userId.slice(0, 8)}`, nameKey: `u-${userId.slice(0, 8)}`,
        passwordHash: 'x', role,
        createdAt: new Date().toISOString(),
      }).run()
      const token = createUserSession(db, userId)
      return `${USER_SESSION_COOKIE_NAME}=${token}`
    },
    cleanup: async () => {
      await app.close()
      vi.unstubAllEnvs()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    },
  }
}

function initRequest(built: Built, key: string) {
  return request(built, {
    method: 'POST',
    url: '/api/v1/mcp',
    headers: { authorization: `Bearer ${key}`, accept: MCP_ACCEPT, 'content-type': 'application/json' },
    payload: INIT,
  })
}

async function toolsFor(built: Built, url: string, key: string): Promise<string[]> {
  const init = await request(built, {
    method: 'POST',
    url,
    headers: { authorization: `Bearer ${key}`, accept: MCP_ACCEPT, 'content-type': 'application/json' },
    payload: INIT,
  })
  const sessionId = init.headers['mcp-session-id'] as string
  const res = await request(built, {
    method: 'POST',
    url,
    headers: {
      authorization: `Bearer ${key}`,
      accept: MCP_ACCEPT,
      'content-type': 'application/json',
      'mcp-session-id': sessionId,
    },
    payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  })
  // Streamable HTTP answers a POST as SSE, so the JSON-RPC body arrives as a
  // `data:` frame rather than a bare payload.
  const frame = res.body.split('\n').find(line => line.startsWith('data:'))
  const parsed = JSON.parse((frame ?? res.body).replace(/^data:\s*/, '')) as {
    result?: { tools?: { name: string }[] }
  }
  return (parsed.result?.tools ?? []).map(tool => tool.name)
}

// Plain read credentials lack administrator and named live grants.
function plainReadTool(tool: CanonryMcpTool): boolean {
  return tool.access === 'read' && !tool.requiredScope && !tool.anyOfScopes && tool.openApiOperations.every(readOnlyKeyMaySend)
    && (tool.tier !== 'webflow' || toolOperationAccess(tool) === OperationAccesses.stored)
}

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

  it('accepts explicit research consent without granting unrelated mutations', async () => {
    await built.cleanup()
    built = await buildServer(true)
    const token = await mintAccessToken(built, { scope: 'read research.run offline_access' })
    const first = await initRequest(built, token)
    expect(first.statusCode).toBe(200)
    expect(built.sessionKeys()).toEqual([{ scopes: ['read', 'research.run'], revokedAt: null }])
    const tools = await toolsFor(built, '/api/v1/mcp', token)
    expect(tools).toContain('canonry_research_run_start')
    expect(tools).toContain('canonry_research_batch_start')
    expect(tools).not.toContain('canonry_measurement_query_template_upsert')
    const storedTools = await toolsFor(built, '/api/v1/mcp/readonly', token)
    expect(storedTools).not.toContain('canonry_research_run_start')
    expect(storedTools).not.toContain('canonry_research_batch_start')
    expect(built.sessionKeys().at(-1)).toEqual({ scopes: ['read'], revokedAt: null })
  })

  it.each([
    { method: 'POST', payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' } },
    { method: 'POST', payload: { ...INIT, params: {} } },
    { method: 'GET', payload: undefined },
    { method: 'DELETE', payload: undefined },
  ])('does not mint an OAuth session key for an invalid opening request ($method)', async ({ method, payload }) => {
    const token = await mintAccessToken(built)
    const response = await request(built, {
      method,
      url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${token}`, accept: MCP_ACCEPT },
      payload,
    })
    expect(response.statusCode).toBe(400)
    expect(built.sessionKeys()).toEqual([])
    // A failed opening attempt must not poison a later valid initialization.
    const valid = await initRequest(built, token)
    expect(valid.statusCode).toBe(200)
    expect(built.sessionKeys()).toEqual([{ scopes: ['read'], revokedAt: null }])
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

  it('reports MCP availability without opening a session', async () => {
    const res = await request(built, { method: 'GET', url: '/health' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ mcp: { status: 'available' } })
    expect(built.sessionKeys()).toEqual([])
  })

  it('challenges an unauthenticated caller with its discovery document', async () => {
    // RFC 9728 s5.1. This header is the entire entry point: a client holding no
    // credential learns from it where the authorization server lives. Without
    // it there is nothing to discover and the connector simply fails.
    const res = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp',
      headers: { accept: MCP_ACCEPT, 'content-type': 'application/json' },
      payload: INIT,
    })
    expect(res.statusCode).toBe(401)
    const challenge = res.headers['www-authenticate'] as string
    expect(challenge).toContain('Bearer')
    expect(challenge).toContain('/.well-known/oauth-protected-resource/api/v1/mcp')
  })

  it.each(['/mcp', '/mcp/readonly', '/mcp/x/gsc/readonly'])('discovers the canonical OAuth audience for %s', async (segment) => {
    const unauthenticated = await request(built, { method: 'POST', url: `/api/v1${segment}`, headers: { accept: MCP_ACCEPT }, payload: INIT })
    expect(unauthenticated.statusCode).toBe(401)
    expect(unauthenticated.headers['www-authenticate']).toContain(`/.well-known/oauth-protected-resource/api/v1${segment}`)
    const res = await request(built, { method: 'GET', url: `/.well-known/oauth-protected-resource/api/v1${segment}` })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      resource: 'https://instance.example.com/api/v1/mcp',
      authorization_servers: ['https://instance.example.com'],
      bearer_methods_supported: ['header'],
    })
  })

  it('accepts an OAuth access token as a bearer on the MCP endpoint', async () => {
    // The link that makes the whole chain work: a hosted client cannot present
    // an api key, so if this fails OAuth is decorative.
    const token = await mintAccessToken(built)
    const res = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${token}`, accept: MCP_ACCEPT, 'content-type': 'application/json' },
      payload: INIT,
    })
    expect(res.statusCode).toBeLessThan(400)
    expect(res.headers['mcp-session-id']).toBeTruthy()
  })

  it('a read-scoped token from an ADMIN cannot mint an api key', async () => {
    // The escalation this closes. The token used to carry the person's ROLE
    // scopes and was accepted on every REST route, so an admin approving a
    // `scope=read` connector handed it full admin — enough to mint a root
    // cnry_* key through POST /api/v1/keys and keep it after revocation.
    const token = await mintAccessToken(built, { role: 'admin', scope: 'read' })
    const res = await request(built, {
      method: 'POST',
      url: '/api/v1/keys',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: { name: 'pwned' },
    })
    expect(res.statusCode).toBeGreaterThanOrEqual(400)
  })

  it('an OAuth token cannot authenticate general REST routes', async () => {
    // Confinement, checked independently of scope: the token is minted for the
    // MCP resource and must not authenticate the wider REST surface at all.
    const token = await mintAccessToken(built, { role: 'admin', scope: 'read' })
    const rest = await request(built, {
      method: 'GET',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(rest.statusCode).toBe(401)

    const mcp = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${token}`, accept: MCP_ACCEPT, 'content-type': 'application/json' },
      payload: INIT,
    })
    expect(mcp.statusCode).toBeLessThan(400)
  })

  it('mints an ephemeral key for an OAuth session and REVOKES it on close', async () => {
    // Two defects in one test. The tool call re-enters over HTTP, where an
    // OAuth token is deliberately refused, so without a session-scoped api key
    // every tool call fails while initialize and tools/list look healthy.
    // And a client-initiated DELETE closes the transport directly, bypassing
    // the close() path — so revoking only there leaked a live credential on
    // every well-behaved client that ended its own session.
    const token = await mintAccessToken(built)
    const init = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${token}`, accept: MCP_ACCEPT, 'content-type': 'application/json' },
      payload: INIT,
    })
    const sessionId = init.headers['mcp-session-id']!

    const live = built.sessionKeys()
    expect(live.length).toBe(1)
    expect(live[0]!.revokedAt).toBeNull()
    // Exactly the authority already resolved for the caller, never more.
    expect(live[0]!.scopes).toEqual(['read'])

    await request(built, {
      method: 'DELETE',
      url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${token}`, accept: MCP_ACCEPT, 'mcp-session-id': sessionId },
    })

    const after = built.sessionKeys()
    expect(after[0]!.revokedAt).not.toBeNull()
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

describe('MCP over Streamable HTTP', () => {
  let built: Built

  beforeEach(async () => {
    built = await buildServer()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await built.cleanup()
  })

  it('refuses an unauthenticated caller', async () => {
    // The whole reason this mounts inside the api-routes scope. A route on the
    // root app has no auth hook and would answer this 200.
    const res = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp',
      headers: { accept: MCP_ACCEPT, 'content-type': 'application/json' },
      payload: INIT,
    })
    expect(res.statusCode).toBe(401)
  })

  it('admits a READ-ONLY key through the write-method gate', async () => {
    // The positive case for `transportEnvelope`. Without it the global
    // read-only gate 403s this POST before the handler ever runs, and a
    // read-only credential is useless to a hosted client.
    const res = await initRequest(built, built.readOnlyKey)
    expect(res.statusCode).not.toBe(403)
    expect(res.statusCode).toBeLessThan(400)
  })

  it('connects Search Console and GA4 through specialist MCP, browser consent and property selection', async () => {
    const project = 'google-project'
    const siteUrl = 'sc-domain:google.example'
    const profile = {
      siteUrl: 'sc-creator-profile:tiktok.com/user/7539021032649156782',
      permissionLevel: 'siteOwner', platformProperty: { platform: 'tiktok', handle: '@harborline' },
    }
    const page = 'https://www.tiktok.com/@harborline/video/7539021032649156783'
    const propertyId = '321'
    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.origin === built.origin) return realFetch(input, init)
      if (url.origin === 'http://127.0.0.1:4100') {
        const target = built.origin + url.pathname + url.search
        return realFetch(input instanceof Request ? new Request(target, input) : target, init)
      }
      if (url.href === 'https://oauth2.googleapis.com/token') {
        return Promise.resolve(Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600 }))
      }
      if (url.href === 'https://www.googleapis.com/webmasters/v3/sites') {
        return Promise.resolve(Response.json({ siteEntry: [{ siteUrl, permissionLevel: 'siteOwner' }, profile] }))
      }
      if (url.href === `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(profile.siteUrl)}/searchAnalytics/query`) {
        const { dimensions, scope } = JSON.parse(String(init?.body)) as { dimensions: string[]; scope: string }
        if (dimensions.length === 0) {
          const total = scope === GscReportScopes.overall
            ? { clicks: 10_500, impressions: 250_000, ctr: 0.042 }
            : { clicks: 2_100, impressions: 100_000, ctr: 0.021 }
          return Promise.resolve(Response.json({ responseAggregationType: 'byProperty', rows: [total] }))
        }
        if (dimensions[0] === GscReportDimensions.date) {
          return Promise.resolve(Response.json({ responseAggregationType: 'byProperty', rows: [
            { keys: ['2026-11-15'], clicks: 1200, impressions: 60_000, ctr: 0.02 },
            { keys: ['2026-11-16'], clicks: 900, impressions: 40_000, ctr: 0.0225 },
          ] }))
        }
        return Promise.resolve(Response.json({
          responseAggregationType: 'byPage', rows: [{ keys: [page], clicks: 42, impressions: 1250, ctr: 0.0336 }],
        }))
      }
      if (url.origin === 'https://analyticsadmin.googleapis.com' && url.pathname === '/v1beta/accountSummaries') {
        return Promise.resolve(Response.json({ accountSummaries: [{ displayName: 'Test account', propertySummaries: [{ displayName: 'Test property', property: 'properties/321' }] }] }))
      }
      if (url.href === 'https://analyticsdata.googleapis.com/v1beta/properties/321:runReport') {
        return Promise.resolve(Response.json({ rows: [] }))
      }
      throw new Error(`Unexpected provider request: ${url.origin}${url.pathname}`)
    })
    const created = await request(built, { method: 'PUT', url: `/api/v1/projects/${project}`, headers: { authorization: `Bearer ${built.wildcardKey}` }, payload: { displayName: 'Google', canonicalDomain: 'google.example', country: 'US', language: 'en' } })
    expect(created.statusCode).toBeLessThan(300)
    for (const tier of ['gsc', 'ga'] as const) {
      const mcp = new Client({ name: 'connection-test', version: '1' })
      const endpoint = new URL(`${built.origin}/api/v1/mcp/x/${tier}`)
      await mcp.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { authorization: `Bearer ${built.wildcardKey}` } } }))
      try {
        const startTool = tier === 'gsc' ? 'canonry_gsc_connect' : 'canonry_ga_oauth_start'
        const invalid = tier === 'gsc'
          ? { name: startTool, arguments: { project, publicUrl: 'https://elsewhere.example' } }
          : { name: 'canonry_ga_connect', arguments: { project, propertyId, keyJson: '{}' } }
        expect((await mcp.callTool(invalid)).structuredContent).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
        const started = await mcp.callTool({ name: startTool, arguments: { project } })
        expect(started.structuredContent).toMatchObject({ redirectUri: 'https://instance.example.com/api/v1/google/callback', authUrl: expect.any(String) })
        const authUrl = new URL(String(started.structuredContent?.authUrl))
        expect(authUrl.origin).toBe('https://accounts.google.com')
        expect(authUrl.searchParams.get('scope')).toContain(tier === 'gsc' ? '/auth/webmasters' : '/auth/analytics.readonly')
        const callback = new URL(String(started.structuredContent?.redirectUri))
        callback.searchParams.set('state', authUrl.searchParams.get('state')!)
        callback.searchParams.set('code', 'fixture-code')
        expect((await request(built, { method: 'GET', url: callback.pathname + callback.search })).statusCode).toBe(200)
        if (tier === 'gsc') {
          const properties = await mcp.callTool({ name: 'canonry_gsc_properties', arguments: { project } })
          expect(properties.structuredContent).toEqual({ sites: [{ siteUrl, permissionLevel: 'siteOwner' }, profile] })
          const selected = await mcp.callTool({ name: 'canonry_gsc_set_property', arguments: { project, siteUrl } })
          expect(selected.structuredContent).toMatchObject({ connectionType: 'gsc', propertyId: siteUrl })
          const params = {
            startDate: '2026-11-01', endDate: '2026-11-30', siteUrl: profile.siteUrl,
            type: 'webMultimodal', dimension: 'page', limit: 10, offset: 20,
          }
          const report = await mcp.callTool({ name: 'canonry_gsc_report', arguments: { project, ...params, view: 'dashboard' } })
          expect(report.structuredContent).toEqual({
            ...params, scope: 'generativeAi', responseAggregationType: 'byPage', nextOffset: null,
            rows: [{ key: page, clicks: 42, impressions: 1250, ctr: 0.0336, position: null }],
            dashboard: {
              totals: { clicks: 2100, impressions: 100_000, ctr: 0.021, position: null },
              overall: { clicks: 10_500, impressions: 250_000, ctr: 0.042, position: null },
              daily: [
                { date: '2026-11-15', clicks: 1200, impressions: 60_000, ctr: 0.02, position: null },
                { date: '2026-11-16', clicks: 900, impressions: 40_000, ctr: 0.0225, position: null },
              ],
              clickShare: 0.2, impressionShare: 0.4,
            },
          })
          const cli = vi.spyOn(clientModule, 'createApiClient').mockReturnValue(new ApiClient(built.origin, built.wildcardKey, { skipProbe: true }))
          const log = vi.spyOn(console, 'log').mockImplementation(() => {})
          try {
            await dispatchRegisteredCommand([
              'google', 'report', project, '--site-url', params.siteUrl, '--start', params.startDate, '--end', params.endDate,
              '--dashboard', '--scope', 'generativeAi', '--type', 'webMultimodal', '--dimension', 'page', '--limit', '10', '--offset', '20',
            ], 'json', GOOGLE_CLI_COMMANDS)
            expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([report.structuredContent])
          } finally {
            log.mockRestore()
            cli.mockRestore()
          }
          const status = await mcp.callTool({ name: 'canonry_google_connections_list', arguments: { project } })
          expect(status.structuredContent).toMatchObject({ items: [expect.objectContaining({ propertyId: siteUrl })] })
        } else {
          const properties = await mcp.callTool({ name: 'canonry_ga_properties', arguments: { project } })
          expect(properties.structuredContent).toEqual({ properties: [{ propertyId, displayName: 'Test property', accountName: 'Test account' }] })
          const selected = await mcp.callTool({ name: 'canonry_ga_connect', arguments: { project, propertyId } })
          expect(selected.structuredContent).toEqual({ connected: true, authMethod: 'oauth', propertyId })
          const status = await mcp.callTool({ name: 'canonry_ga_status', arguments: { project } })
          expect(status.structuredContent).toMatchObject({ connected: true, authMethod: 'oauth', propertyId })
        }
      } finally {
        await mcp.close()
      }
    }
    // Both projects use the same domain-wide Google login. The sibling's own
    // wildcard key must not replace either saved property or enumerate the login.
    const root = new ApiClient(built.origin, built.wildcardKey, { skipProbe: true })
    const ownerKey = await root.createApiKey({ name: 'scoped-owner', projectId: created.json<{ id: string }>().id, scopes: ['*'] })
    const owner = new ApiClient(built.origin, ownerKey.key, { skipProbe: true })
    const writerKey = await root.createApiKey({ name: 'instance-writer', scopes: ['write'] })
    const writer = new ApiClient(built.origin, writerKey.key, { skipProbe: true })
    await expect(owner.googleConnect(project, { type: 'ga4', propertyId: '999' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(writer.googleConnect(project, { type: 'gsc', propertyId: 'sc-domain:other.example' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const pending = await writer.googleConnect(project, { type: 'ga4' })
    const sibling = await root.putProject('google-sibling', { displayName: 'Sibling', canonicalDomain: 'google.example', country: 'US', language: 'en' })
    const pendingState = new URL(pending.authUrl).searchParams.get('state')!
    const callback = new URL(pending.redirectUri)
    callback.search = new URLSearchParams({ state: pendingState, code: 'fixture-code' }).toString()
    expect((await request(built, { method: 'GET', url: callback.pathname + callback.search })).statusCode).toBe(403)
    await expect(writer.googleConnect(project, { type: 'ga4' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(owner.googleDisconnect(project, 'gsc')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(writer.gaDisconnect(project)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const siblingKey = await root.createApiKey({ name: 'sibling-admin', scopes: ['*'], projectId: sibling.id })
    const scoped = new ApiClient(built.origin, siblingKey.key, { skipProbe: true })
    await expect(scoped.googleSetProperty(sibling.name, 'gsc', 'sc-domain:sibling.example')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(scoped.gaConnect(sibling.name, { propertyId: '123' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(scoped.googleConnect(sibling.name, { type: 'gsc' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const reader = new ApiClient(built.origin, built.readOnlyKey, { skipProbe: true })
    await expect(reader.googleProperties(project)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(reader.gaProperties(project)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await root.googleConnections(project)).toEqual(expect.arrayContaining([
      expect.objectContaining({ connectionType: 'gsc', propertyId: siteUrl }),
      expect.objectContaining({ connectionType: 'ga4', propertyId }),
    ]))
  })

  it('previews schedule timing over authenticated MCP and CLI without enabling recurrence', async () => {
    routeMcpClientToListener(built)
    const created = await request(built, { method: 'PUT', url: '/api/v1/projects/preview-project', headers: { authorization: `Bearer ${built.wildcardKey}` }, payload: { displayName: 'Preview', canonicalDomain: 'preview.example', country: 'US', language: 'en' } })
    expect(created.statusCode).toBeLessThan(300)
    const before = await request(built, { method: 'GET', url: '/api/v1/projects/preview-project/schedules', headers: { authorization: `Bearer ${built.readOnlyKey}` } })
    expect(before.statusCode).toBe(200)
    const timing = { preset: 'daily@9', timezone: 'America/New_York' }
    const api = await request(built, { method: 'POST', url: '/api/v1/projects/preview-project/schedule/preview', headers: { authorization: `Bearer ${built.readOnlyKey}` }, payload: timing })
    expect(api.statusCode).toBe(200)
    const endpoint = '/api/v1/mcp/x/setup'
    const initialized = await request(built, { method: 'POST', url: endpoint, headers: { authorization: `Bearer ${built.readOnlyKey}`, accept: MCP_ACCEPT, 'content-type': 'application/json' }, payload: INIT })
    const mcp = await request(built, { method: 'POST', url: endpoint, headers: { authorization: `Bearer ${built.readOnlyKey}`, accept: MCP_ACCEPT, 'mcp-session-id': initialized.headers['mcp-session-id']! }, payload: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'canonry_schedule_preview', arguments: { project: 'preview-project', timing } } } })
    expect(mcp.statusCode).toBe(200)
    const frame = mcp.body.split('\n').find(line => line.startsWith('data:'))
    const result = JSON.parse((frame ?? mcp.body).replace(/^data:\s*/, '')) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(result.result.isError, JSON.stringify(result.result)).not.toBe(true)
    expect(JSON.parse(result.result.content[0]!.text)).toEqual(api.json())
    const client = new ApiClient(built.origin, built.readOnlyKey, { skipProbe: true })
    vi.spyOn(clientModule, 'createApiClient').mockReturnValue(client)
    const output: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation(value => { output.push(String(value)) })
    await dispatchRegisteredCommand(['schedule', 'preview', 'preview-project', '--preset', timing.preset, '--timezone', timing.timezone], 'json', SCHEDULE_CLI_COMMANDS)
    log.mockRestore()
    expect(output.map(line => JSON.parse(line))).toEqual([api.json()])
    const stored = await request(built, { method: 'GET', url: '/api/v1/projects/preview-project/schedules', headers: { authorization: `Bearer ${built.readOnlyKey}` } })
    expect(stored.statusCode).toBe(200)
    expect(stored.json()).toEqual(before.json())
  })

  it('edits a paused integration schedule through the CLI and reads it back through MCP', async () => {
    routeMcpClientToListener(built)
    const project = 'scheduled-project'
    const headers = { authorization: `Bearer ${built.wildcardKey}` }
    const created = await request(built, { method: 'PUT', url: `/api/v1/projects/${project}`, headers,
      payload: { displayName: 'Scheduled', canonicalDomain: 'scheduled.example', country: 'US', language: 'en' } })
    expect(created.statusCode).toBe(201)
    const mcp = new Client({ name: 'schedule-test', version: '1' })
    await mcp.connect(new StreamableHTTPClientTransport(new URL(built.origin + '/api/v1/mcp/x/setup'), { requestInit: { headers } }))
    try {
      const schedule = { kind: 'ga-sync', enabled: false, preset: 'daily@7', timezone: 'America/Chicago', expectedUpdatedAt: null }
      const result = await mcp.callTool({ name: 'canonry_schedule_set', arguments: { project, schedule } })
      expect(result.structuredContent).toMatchObject({ kind: 'ga-sync', enabled: false, timezone: 'America/Chicago' })
      const stdio = new ApiClient(built.origin, built.wildcardKey, { skipProbe: true, clientName: 'canonry-mcp', surface: 'mcp-stdio' })
      expect(await stdio.listSchedules(project)).toContainEqual(result.structuredContent)

      const client = new ApiClient(built.origin, built.wildcardKey, { skipProbe: true })
      vi.spyOn(clientModule, 'createApiClient').mockReturnValue(client)
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
      await dispatchRegisteredCommand(['schedule', 'set', project, '--kind', 'ga-sync', '--preset', 'weekly@wed@11'], 'json', SCHEDULE_CLI_COMMANDS)
      const saved = await mcp.callTool({ name: 'canonry_schedule_get', arguments: { project, kind: 'ga-sync' } })
      expect(saved.structuredContent).toMatchObject({ kind: 'ga-sync', enabled: false, preset: 'weekly@wed@11', timezone: 'America/Chicago', nextRunAt: null })
      expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual(saved.structuredContent)

      const edited = await mcp.callTool({ name: 'canonry_schedule_set', arguments: { project, schedule: { kind: 'ga-sync', preset: 'daily@8' } } })
      expect(edited.structuredContent).toMatchObject({ kind: 'ga-sync', enabled: false, preset: 'daily@8', nextRunAt: null })
      const resumed = await stdio.putSchedule(project, { kind: 'ga-sync', preset: 'daily@8', enabled: true })
      expect(resumed).toMatchObject({ kind: 'ga-sync', enabled: true, nextRunAt: expect.any(String) })
    } finally { await mcp.close() }
  })

  it('keeps pauses and rejects stale MCP edits when a 7.172.0 server defaults omitted enabled to true', async () => {
    const project = 'legacy-refresh'
    const operator = new ApiClient(built.origin, built.wildcardKey, { skipProbe: true })
    await operator.putProject(project, { displayName: 'Legacy', canonicalDomain: 'legacy.example', country: 'US', language: 'en' })
    const tool = canonryMcpTools.find(candidate => candidate.name === 'canonry_schedule_set')!
    let pauseBeforeSave = false
    const adapter = new ApiClient(built.origin, built.wildcardKey, {
      skipProbe: true, clientName: 'canonry-mcp', surface: 'mcp-stdio',
      fetch: async (input, init) => {
        const req = new Request(input, init)
        if (req.method !== 'PUT') return fetch(req)
        const body = await req.clone().json() as { kind: string }
        if (pauseBeforeSave) await operator.putSchedule(project, { kind: body.kind, preset: 'daily', enabled: false })
        // Recreate only the old request default. The real server applies authorization and revision checks.
        return fetch(req, { body: JSON.stringify({ enabled: true, ...body }) })
      },
    })
    const edit = (kind: string, expectedUpdatedAt?: string) =>
      tool.handler(adapter, tool.inputSchema.parse({ project, schedule: { kind, preset: 'weekly', expectedUpdatedAt } }))
    const conflict = { code: 'SCHEDULE_VERSION_CONFLICT', details: { httpStatus: 409 } }
    for (const kind of ['gbp-sync', 'ads-sync', 'data-refresh']) {
      const paused = await operator.putSchedule(project, { kind, preset: 'daily', enabled: false })
      await expect(edit(kind)).resolves.toMatchObject({ kind, preset: 'weekly', enabled: false, nextRunAt: null })
      await expect(edit(kind, paused.updatedAt)).rejects.toMatchObject(conflict)
    }

    const resumed = await adapter.putSchedule(project, { kind: 'ads-sync', preset: 'daily', enabled: true })
    expect(resumed).toMatchObject({ enabled: true, nextRunAt: expect.any(String) })
    await operator.deleteSchedule(project, 'gbp-sync')
    pauseBeforeSave = true
    for (const kind of ['ads-sync', 'gbp-sync']) {
      await expect(edit(kind)).rejects.toMatchObject(conflict)
      expect(await operator.getSchedule(project, kind)).toMatchObject({ preset: 'daily', enabled: false })
    }
  })

  it('automatically narrows a logs.read-only credential to read tools', async () => {
    const created = await request(built, {
      method: 'POST', url: '/api/v1/keys', headers: { authorization: `Bearer ${built.wildcardKey}` },
      payload: { name: 'log observer', scopes: ['logs.read'] },
    })
    expect(created.statusCode).toBe(200)
    const key = created.json().key as string
    const tools = await toolsFor(built, '/api/v1/mcp', key)
    expect(tools).toEqual([...canonryMcpTools.filter(tool => plainReadTool(tool) && !tool.requiresOperator && !tool.requiresConnectionProfile).map(tool => tool.name), 'canonry_help'])
    expect(tools).not.toContain('canonry_logs_list')
  })

  it('forwards a Webflow live-read grant to the tool call on the hosted endpoint', async () => {
    routeMcpClientToListener(built)
    const project = 'catalog-webflow'
    const rootHeaders = { authorization: `Bearer ${built.wildcardKey}` }
    const created = await request(built, {
      method: 'PUT', url: '/api/v1/projects/' + project, headers: rootHeaders,
      payload: { displayName: 'Webflow', canonicalDomain: 'webflow.example', country: 'US', language: 'en' },
    })
    expect(created.statusCode).toBe(201)
    const issued = await request(built, {
      method: 'POST', url: '/api/v1/keys', headers: rootHeaders,
      payload: { name: 'Webflow live reader', scopes: [WEBFLOW_LIVE_READ_SCOPE] },
    })
    expect(issued.statusCode).toBe(200)
    const { key } = issued.json<{ key: string }>()
    const endpoint = new URL(built.origin + '/api/v1/mcp')
    const client = new Client({ name: 'webflow-scope-test', version: '1' })
    try {
      await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: {
        headers: { authorization: 'Bearer ' + key },
      } }))
      const names = (await client.listTools()).tools.map(tool => tool.name)
      expect(names).toContain('canonry_webflow_status')
      expect(names).toContain('canonry_webflow_seo_context')
      expect(names).not.toContain('canonry_webflow_page_meta_preview')
      const result = await client.callTool({ name: 'canonry_webflow_status', arguments: { project } })
      expect(result.structuredContent).toEqual({ status: 'not_connected', connected: false, projectName: project })
    } finally {
      await client.close()
    }
  })

  it('exposes internal reads only for host-approved bearers, never customer-admin OAuth', async () => {
    const names = ['canonry_logs_list', 'canonry_telemetry_get']
    const operatorTools = await toolsFor(built, '/api/v1/mcp/readonly', built.operatorKey)
    expect(operatorTools).toEqual(expect.arrayContaining(names))
    expect(operatorTools).not.toContain('canonry_telemetry_update')
    const token = await mintAccessToken(built, { role: 'admin', scope: 'read research.run' })
    const customerTools = await toolsFor(built, '/api/v1/mcp', token)
    for (const name of [...names, 'canonry_telemetry_update']) expect(customerTools).not.toContain(name)
  })

  it('issues a session id on initialize and accepts it on a follow-up', async () => {
    const first = await initRequest(built, built.readOnlyKey)
    const sessionId = first.headers['mcp-session-id']
    expect(typeof sessionId).toBe('string')

    const second = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp',
      headers: {
        authorization: `Bearer ${built.readOnlyKey}`,
        accept: MCP_ACCEPT,
        'content-type': 'application/json',
        'mcp-session-id': sessionId as string,
      },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    })
    expect(second.statusCode).toBeLessThan(400)
  })

  it('refuses a session id belonging to a different credential', async () => {
    // A session is pinned to the key that opened it. Without this, a leaked
    // session id would let any authenticated caller ride another caller's
    // server — and inherit its tool scope, which is the escalation that
    // matters: a read-only caller reusing a wildcard session.
    const first = await initRequest(built, built.wildcardKey)
    const sessionId = first.headers['mcp-session-id'] as string
    expect(typeof sessionId).toBe('string')

    const stolen = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp',
      headers: {
        authorization: `Bearer ${built.readOnlyKey}`,
        accept: MCP_ACCEPT,
        'content-type': 'application/json',
        'mcp-session-id': sessionId,
      },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    })
    expect(stolen.statusCode).toBe(404)
  })


  it.each([
    ['/api/v1/mcp', false], ['/api/v1/mcp', true],
    ['/api/v1/mcp/readonly', false], ['/api/v1/mcp/readonly', true],
  ] as const)('exposes the entire permitted catalog at %s (read-only key: %s)', async (url, readOnlyKey) => {
    const tools = await toolsFor(built, url, readOnlyKey ? built.readOnlyKey : built.wildcardKey)
    const readOnly = readOnlyKey || url.endsWith('/readonly')
    const expected = canonryMcpTools.filter(tool => !tool.requiresOperator && !tool.requiresConnectionProfile && (url.endsWith('/readonly')
      ? toolOperationAccess(tool) === OperationAccesses.stored && (!readOnlyKey || plainReadTool(tool))
      : !readOnly || plainReadTool(tool))).map(tool => tool.name)
    expect(tools).toEqual([...expected, 'canonry_help'])
    expect(tools).toEqual(expect.arrayContaining([
      'canonry_project_overview', 'canonry_visibility_report',
      'canonry_measurement_overview', 'canonry_measurement_property_evidence',
      'canonry_measurement_portfolio_summary', 'canonry_measurement_property_questions',
      'canonry_measurement_question_result', 'canonry_measurement_property_competitors',
      'canonry_measurement_changes', 'canonry_measurement_data_quality',
      'canonry_gsc_performance', 'canonry_ga_status', 'canonry_gbp_locations',
      'canonry_ads_status', 'canonry_traffic_sources_list',
      'canonry_research_runs_list', 'canonry_measurement_setup',
      'canonry_google_ads_status', 'canonry_gtm_status', 'canonry_conversion_tracking_contracts',
    ]))
    expect(tools.includes('canonry_memory_list')).toBe(!readOnlyKey)
    expect(tools.includes('canonry_research_batch_start')).toBe(!readOnly)
    expect(tools).not.toContain('canonry_load_toolkit')
  })

  it('exposes the authorized read tools to an OAuth reader', async () => {
    const token = await mintAccessToken(built, { role: 'admin', scope: 'read' })
    const tools = await toolsFor(built, '/api/v1/mcp', token)
    const expected = canonryMcpTools.filter(tool => plainReadTool(tool) && !tool.requiresOperator).map(tool => tool.name)
    expect(tools).toEqual([...expected, 'canonry_help'])
    expect(tools).not.toContain('canonry_measurement_plan_compile_preview')
    expect(tools).not.toContain('canonry_measurement_plan_diff_preview')
  })

  it('a /readonly endpoint narrows even a WILDCARD key', async () => {
    // The safety property that makes a /readonly URL a guarantee rather than a
    // naming convention: the path forces the read-only catalog regardless of
    // how much authority the presented key carries.
    const full = await toolsFor(built, '/api/v1/mcp', built.wildcardKey)
    const readOnly = await toolsFor(built, '/api/v1/mcp/readonly', built.wildcardKey)
    expect(readOnly.length).toBeLessThan(full.length)
    for (const name of readOnly) expect(full).toContain(name)
  })

  it('publishes an explicit stored-only inventory with one guide resource and no prompts', async () => {
    const url = '/api/v1/mcp/readonly'
    const initialized = await request(built, { method: 'POST', url,
      headers: { authorization: `Bearer ${built.wildcardKey}`, accept: MCP_ACCEPT }, payload: INIT })
    const headers = { authorization: `Bearer ${built.wildcardKey}`, accept: MCP_ACCEPT,
      'mcp-session-id': initialized.headers['mcp-session-id']! }
    const rpc = async (method: string, params?: Record<string, unknown>) => {
      const response = await request(built, { method: 'POST', url, headers,
        payload: { jsonrpc: '2.0', id: 2, method, ...(params ? { params } : {}) } })
      expect(response.statusCode).toBe(200)
      const frame = response.body.split('\n').find(line => line.startsWith('data:'))
      return JSON.parse((frame ?? response.body).replace(/^data:\s*/, '')) as {
        result?: { isError?: boolean; content?: { type: string; text: string }[]; tools?: { name: string; annotations: Record<string, boolean> }[]; resources?: { uri: string }[]; resourceTemplates?: unknown[]; contents?: { uri: string; mimeType: string; text: string }[] }
        error?: { code: number }
      }
    }
    const tools = (await rpc('tools/list')).result!.tools!
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: true, idempotentHint: true, destructiveHint: false })
      expect(typeof tool.annotations.openWorldHint, tool.name).toBe('boolean')
    }
    const names = tools.map(tool => tool.name)
    for (const name of ['canonry_doctor', 'canonry_gbp_accounts', 'canonry_gsc_sitemaps', 'canonry_gsc_properties', 'canonry_gsc_connect', 'canonry_gsc_set_property', 'canonry_ga_oauth_start', 'canonry_ga_connect', 'canonry_research_run_start', 'canonry_providers_reload', 'canonry_provider_settings_update', 'canonry_provider_disconnect', 'canonry_provider_test', 'canonry_load_toolkit']) {
      expect(names).not.toContain(name)
      expect((await rpc('tools/call', { name, arguments: {} })).error).toMatchObject({ code: -32602 })
    }
    expect((await rpc('resources/list')).result!.resources).toEqual([
      expect.objectContaining({ uri: 'canonry://agent-operations/v1' }),
    ])
    expect((await rpc('resources/templates/list')).result!.resourceTemplates).toEqual([])
    const guide = (await rpc('resources/read', { uri: 'canonry://agent-operations/v1' })).result!.contents!
    expect(guide).toEqual([expect.objectContaining({ uri: 'canonry://agent-operations/v1', mimeType: 'text/markdown' })])
    expect(guide[0]!.text).toContain('canonry_help')
    expect((await rpc('prompts/list')).error?.code).toBe(-32601)
  })

  it.each([
    ['live read', (client: ApiClient) => client.runDoctor()],
    ['write', (client: ApiClient) => client.putProject('accidental-write', { canonicalDomain: 'synthetic.example', displayName: 'Synthetic', country: 'US', language: 'en' })],
  ] as const)('refuses a %s from a misclassified stored tool before opening the inner HTTP request', async (_kind, dispatch) => {
    // Fault-inject a handler mistake while preserving its advertised read contract.
    // The actual ApiClient and hosted transport must independently refuse it.
    const tool = canonryMcpTools.find(candidate => candidate.name === 'canonry_projects_list')! as CanonryMcpTool
    vi.spyOn(tool, 'handler').mockImplementation(client => dispatch(client))
    const realFetch = globalThis.fetch
    const attemptedInnerRequests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const target = input instanceof Request ? input.url : String(input)
      if (target.startsWith('http://127.0.0.1:4100/')) {
        attemptedInnerRequests.push(target)
        return Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))
      }
      return realFetch(input, init)
    })
    const url = '/api/v1/mcp/readonly'
    const initialized = await request(built, { method: 'POST', url,
      headers: { authorization: `Bearer ${built.wildcardKey}`, accept: MCP_ACCEPT }, payload: INIT })
    const response = await request(built, { method: 'POST', url,
      headers: { authorization: `Bearer ${built.wildcardKey}`, accept: MCP_ACCEPT, 'mcp-session-id': initialized.headers['mcp-session-id']! },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool.name, arguments: {} } } })
    expect(response.statusCode).toBe(200)
    const frame = response.body.split('\n').find(line => line.startsWith('data:'))
    const result = JSON.parse((frame ?? response.body).replace(/^data:\s*/, '')) as { result: { isError: boolean; structuredContent: { error: { code: string } } } }
    expect(result.result).toMatchObject({ isError: true, structuredContent: { error: { code: 'STORED_ONLY_REFUSED' } } })
    expect(attemptedInnerRequests).toEqual([])
  })

  it('a toolkit endpoint adds that toolkit on top of core', async () => {
    const core = canonryMcpTools.filter(tool => tool.tier === 'core' && !tool.requiresConnectionProfile).map(tool => tool.name)
    const withToolkit = await toolsFor(built, '/api/v1/mcp/x/gsc', built.wildcardKey)
    expect(withToolkit.length).toBeGreaterThan(core.length)
    // core rides along, or the toolkit's tools have no project to aim at
    for (const name of core) expect(withToolkit).toContain(name)
    expect(withToolkit).toContain('canonry_gsc_performance')
    expect(withToolkit).not.toContain('canonry_measurement_portfolio_summary')
  })

  it('refuses a session opened on a different segment', async () => {
    // A session id is bound to the endpoint that minted it. Without this, a
    // session opened on a wide segment could be replayed against a narrow URL
    // — or worse, a /readonly session id reused to reach a writable surface.
    const init = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp/x/gsc',
      headers: { authorization: `Bearer ${built.wildcardKey}`, accept: MCP_ACCEPT, 'content-type': 'application/json' },
      payload: INIT,
    })
    const sessionId = init.headers['mcp-session-id'] as string
    expect(typeof sessionId).toBe('string')

    const replayed = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp/readonly',
      headers: {
        authorization: `Bearer ${built.wildcardKey}`,
        accept: MCP_ACCEPT,
        'content-type': 'application/json',
        'mcp-session-id': sessionId,
      },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    })
    expect(replayed.statusCode).toBe(404)
  })

  it('404s an unknown session id rather than silently opening a new one', async () => {
    // A client whose session was reaped must be told to re-initialize.
    const res = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp',
      headers: {
        authorization: `Bearer ${built.readOnlyKey}`,
        accept: MCP_ACCEPT,
        'content-type': 'application/json',
        'mcp-session-id': crypto.randomUUID(),
      },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    })
    expect(res.statusCode).toBe(404)
  })
})
