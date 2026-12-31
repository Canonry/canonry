import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, dashboardSessions, users, type DatabaseClient } from '@canonry/canonry-db'
import { type CanonryConfig } from '../src/config.js'
import { createServer } from '../src/server.js'

// While no password is set, a dashboard opened directly on the server's own
// machine signs in without one. Nothing else may.

const HOST = '127.0.0.1:4100'
const DASHBOARD = { host: HOST, origin: `http://${HOST}` }
const PASSWORD_HASH = 'scrypt$1$AAAAAAAAAAAAAAAA$AAAA'

describe('POST /session/local', () => {
  let tmpDir: string
  let app: Awaited<ReturnType<typeof createServer>> | undefined
  let db: DatabaseClient | undefined

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-local-access-'))
    vi.stubEnv('CANONRY_CONFIG_DIR', tmpDir)
    vi.stubEnv('CANONRY_AGENT_DISABLED', '1')
    vi.stubEnv('CANONRY_DASHBOARD_REQUIRE_PASSWORD', '1')
    vi.stubEnv('DO_NOT_TRACK', '1')
    for (const key of ['CANONRY_BASE_PATH', 'CANONRY_TRUST_PROXY', 'CANONRY_OPERATOR_KEY_IDS', 'CANONRY_EMBED',
      'CANONRY_EMBED_ORIGINS', 'CANONRY_EMBED_VIEWS', 'CANONRY_EMBED_PROJECT_TABS']) {
      vi.stubEnv(key, undefined)
    }
  })

  afterEach(async () => {
    await app?.close()
    db?.$client.close()
    app = undefined
    db = undefined
    fs.rmSync(tmpDir, { recursive: true, force: true })
    vi.unstubAllEnvs()
  })

  async function buildServer(host = '127.0.0.1', configPatch: Partial<CanonryConfig> = {}) {
    const database = path.join(tmpDir, 'test.db')
    db = createTestDatabase(database)
    const rootKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id: 'key_default', name: 'default',
      keyHash: crypto.createHash('sha256').update(rootKey).digest('hex'),
      keyPrefix: rootKey.slice(0, 9), scopes: ['*'], createdAt: new Date().toISOString(),
    }).run()
    const config: CanonryConfig = {
      apiUrl: 'http://localhost:4100', database, apiKey: rootKey, telemetry: false, updateCheck: false, ...configPatch,
    }
    app = await createServer({
      config, configPath: path.join(tmpDir, 'config.yaml'), db, host, logger: false, assetsDir: path.join(tmpDir, 'assets'),
    })
    return { config, rootKey }
  }

  const readSession = async (headers: Record<string, string> = DASHBOARD, remoteAddress?: string) =>
    (await app!.inject({ method: 'GET', url: '/api/v1/session', headers, ...(remoteAddress ? { remoteAddress } : {}) })).json() as Record<string, unknown>
  const openLocal = (headers: Record<string, string> = DASHBOARD, remoteAddress?: string) =>
    app!.inject({ method: 'POST', url: '/api/v1/session/local', headers, ...(remoteAddress ? { remoteAddress } : {}) })
  const cookieOf = (response: Awaited<ReturnType<typeof openLocal>>) =>
    `canonry_session=${response.cookies.find(cookie => cookie.name === 'canonry_session')!.value}`

  function expectRefused(response: Awaited<ReturnType<typeof openLocal>>, status: number, code: string) {
    expect(response.statusCode).toBe(status)
    expect((response.json() as { error: { code: string } }).error.code).toBe(code)
    expect(response.cookies).toEqual([])
    expect(db!.select().from(dashboardSessions).all()).toEqual([])
  }

  it('opens the dashboard on this machine without a password, and records it', async () => {
    const { config, rootKey } = await buildServer()
    expect(await readSession()).toEqual({ authenticated: false, setupRequired: true, localAccess: true })

    const opened = await openLocal()
    expect(opened.statusCode).toBe(200)
    expect(opened.json()).toEqual({ authenticated: true })
    const headers = { ...DASHBOARD, cookie: cookieOf(opened) }
    expect((await app!.inject({ method: 'GET', url: '/api/v1/keys/self', headers })).json())
      .toMatchObject({ id: 'key_default', scopes: ['*'], projectId: null })
    expect(config.dashboardPasswordHash).toBeUndefined()

    const history = await app!.inject({ method: 'GET', url: '/api/v1/history', headers: { host: HOST, authorization: `Bearer ${rootKey}` } })
    expect((history.json() as Array<Record<string, unknown>>).filter(entry => entry.action === 'dashboard-session.created'))
      .toEqual([expect.objectContaining({ actor: 'api-key:key_default', credentialId: null, diff: { authorizedBy: 'local-request' } })])
  })

  it('closes for every browser once a password is set, and keeps the one that set it signed in', async () => {
    await buildServer()
    const other = cookieOf(await openLocal())
    const own = cookieOf(await openLocal())
    const created = await app!.inject({
      method: 'POST', url: '/api/v1/session/setup', headers: { ...DASHBOARD, cookie: own }, payload: { password: 'a long password' },
    })
    expect(created.statusCode).toBe(200)

    expect(await readSession({ ...DASHBOARD, cookie: cookieOf(created) })).toEqual({ authenticated: true, setupRequired: false })
    expect(await readSession({ ...DASHBOARD, cookie: other })).toEqual({ authenticated: false, setupRequired: false })
    const refused = await openLocal()
    expect(refused.statusCode).toBe(401)
    expect(refused.cookies).toEqual([])
  })

  it.each([
    { name: 'a proxied request', headers: { ...DASHBOARD, 'x-forwarded-for': '203.0.113.9' } },
    { name: 'a LAN Host', headers: { host: '192.168.1.10:4100', origin: 'http://192.168.1.10:4100' } },
    { name: 'a non-loopback peer', headers: DASHBOARD, remoteAddress: '203.0.113.9' },
  ])('keeps the password step for $name', async ({ headers, remoteAddress }) => {
    await buildServer()
    expect(await readSession(headers, remoteAddress)).toEqual({ authenticated: false, setupRequired: true })
    expectRefused(await openLocal(headers, remoteAddress), 401, 'AUTH_REQUIRED')
  })

  it.each<{ name: string; host?: string; config?: Partial<CanonryConfig> }>([
    { name: 'binds every address', host: '0.0.0.0' },
    { name: 'has a public URL', config: { publicUrl: 'https://canonry.example.com' } },
    { name: 'has a remote API URL', config: { apiUrl: 'http://canonry.lan:4100' } },
    { name: 'is an embed', config: { embed: { enabled: true, allowedOrigins: ['http://localhost:3000'] } } },
    { name: 'already has a password', config: { dashboardPasswordHash: PASSWORD_HASH } },
  ])('stays closed when the server $name', async ({ host, config }) => {
    await buildServer(host, config)
    expect(await readSession()).not.toHaveProperty('localAccess')
    expectRefused(await openLocal(), 401, 'AUTH_REQUIRED')
  })

  it.each([
    { name: 'another website', headers: { host: HOST, origin: 'https://evil.example' } },
    { name: 'another port on this machine', headers: { host: HOST, origin: 'http://127.0.0.1:3000' } },
    { name: 'no website at all', headers: { host: HOST } },
  ])('refuses a request sent from $name', async ({ headers }) => {
    await buildServer()
    expectRefused(await openLocal(headers), 403, 'FORBIDDEN')
  })

  it('stays closed once named accounts exist', async () => {
    await buildServer()
    db!.insert(users).values({
      id: crypto.randomUUID(), name: 'operator', nameKey: 'operator', passwordHash: 'scrypt$1$AAAA$AAAA', role: 'admin', createdAt: new Date().toISOString(),
    }).run()
    expect(await readSession()).toEqual({ authenticated: false, setupRequired: false })
    expectRefused(await openLocal(), 401, 'AUTH_REQUIRED')
  })

  it('says to run bootstrap when the root key is gone', async () => {
    await buildServer()
    db!.delete(apiKeys).where(eq(apiKeys.id, 'key_default')).run()
    expectRefused(await openLocal(), 401, 'AUTH_INVALID')
  })
})
