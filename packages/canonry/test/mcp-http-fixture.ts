import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, oauthClients, users, type DatabaseClient } from '@canonry/canonry-db'
import { createUserSession, USER_SESSION_COOKIE_NAME } from '@canonry/canonry-api-routes'
import { expect, vi } from 'vitest'

import type { CanonryConfig } from '../src/config.js'
import { createServer } from '../src/server.js'
import { handoffTarget } from './oauth-handoff.js'
import { toolOperationAccess, type CanonryMcpTool } from '../src/mcp/tool-registry.js'
import { OperationAccesses, readOnlyKeyMaySend } from '@canonry/canonry-contracts'

/** Same shape as app.inject, but over the live listener. */
interface InjectLike {
  statusCode: number
  headers: Record<string, string>
  body: string
  json: <T = Record<string, unknown>>() => T
}

export async function request(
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

export const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
}
export const MCP_ACCEPT = 'application/json, text/event-stream'

const PKCE_VERIFIER = 'v'.repeat(64)

/** Drive the real authorize + token flow end to end, as a client would. */
export async function mintAccessToken(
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

export interface Built {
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
export function routeMcpClientToListener(built: Built): void {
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

export async function buildServer(researchAllowViewers = false): Promise<Built> {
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
      db.$client.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    },
  }
}

export function initRequest(built: Built, key: string) {
  return request(built, {
    method: 'POST',
    url: '/api/v1/mcp',
    headers: { authorization: `Bearer ${key}`, accept: MCP_ACCEPT, 'content-type': 'application/json' },
    payload: INIT,
  })
}

export async function toolsFor(built: Built, url: string, key: string): Promise<string[]> {
  const init = await request(built, {
    method: 'POST',
    url,
    headers: { authorization: `Bearer ${key}`, accept: MCP_ACCEPT, 'content-type': 'application/json' },
    payload: INIT,
  })
  expect(init.statusCode).toBe(200)
  const sessionId = init.headers['mcp-session-id'] as string
  expect(sessionId).toBeTruthy()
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
  expect(res.statusCode).toBe(200)
  // Streamable HTTP answers a POST as SSE, so the JSON-RPC body arrives as a
  // `data:` frame rather than a bare payload.
  const frame = res.body.split('\n').find(line => line.startsWith('data:'))
  const parsed = JSON.parse((frame ?? res.body).replace(/^data:\s*/, '')) as {
    result?: { tools?: { name: string }[] }
  }
  return (parsed.result?.tools ?? []).map(tool => tool.name)
}

// Plain read credentials lack administrator and named live grants.
export function plainReadTool(tool: CanonryMcpTool): boolean {
  return tool.access === 'read' && !tool.requiredScope && !tool.anyOfScopes && tool.openApiOperations.every(readOnlyKeyMaySend)
    && (tool.tier !== 'webflow' || toolOperationAccess(tool) === OperationAccesses.stored)
}
