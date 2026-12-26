import { afterEach, beforeEach, expect, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, dashboardSessions, type DatabaseClient } from '@canonry/canonry-db'
import { loadConfig, type CanonryConfig } from '../src/config.js'
import { createServer } from '../src/server.js'

export const SETUP_URL = '/api/v1/session/setup'
export const PASSWORD = 'operator-chosen-password'
export const DEFAULT_KEY_ID = 'key_default'
export const PUBLIC_HOST = 'canonry.example.com'
export const LAN = { host: '192.168.1.10:4100' }
// What a remote visitor sends through a proxy that forwards the client's Host
// and adds no forwarding header (nginx `proxy_set_header Host $host;` alone).
export const LOCAL_LOOKING = { host: 'localhost:4100' }
export const ROOT_KEY_REQUIRED = {
  code: 'AUTH_REQUIRED',
  message: 'Setting the dashboard password requires the root API key (apiKey in config.yaml), unless the request comes directly from this machine to a loopback-bound server that has no external URL, base path, or trusted proxy configured.',
}
export const SERVER_KEY_MISSING = {
  code: 'AUTH_INVALID',
  message: 'Server API key not found — run canonry bootstrap',
}

export interface InjectHeaders { [name: string]: string }
export interface SetupRequestCase { name: string; headers: InjectHeaders; remoteAddress?: string }
export interface ConfiguredAccessCase { name: string; configPatch?: Partial<CanonryConfig>; trustProxy?: string }

// The install and server of the case that is running. Every case opens its own.
export let tmpDir: string
export let app: Awaited<ReturnType<typeof createServer>> | undefined
export let db: DatabaseClient | undefined

/** Gives every case in the calling block its own install directory and none of this machine's settings. */
export function useFirstRunInstall(): void {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-setup-authority-'))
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
}

export async function buildServer(
  host: string,
  configPatch: Partial<CanonryConfig> = {},
  configPath = path.join(tmpDir, 'config.yaml'),
) {
  const database = path.join(tmpDir, 'test.db')
  db = createTestDatabase(database)
  const rootKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
  db.insert(apiKeys).values({
    id: DEFAULT_KEY_ID, name: 'default',
    keyHash: crypto.createHash('sha256').update(rootKey).digest('hex'),
    keyPrefix: rootKey.slice(0, 9), scopes: ['*'], createdAt: new Date().toISOString(),
  }).run()
  const config: CanonryConfig = {
    apiUrl: 'http://localhost:4100', database, apiKey: rootKey, telemetry: false, updateCheck: false,
    ...configPatch,
  }
  const server = await createServer({ config, configPath, db, host, logger: false, assetsDir: path.join(tmpDir, 'assets') })
  app = server
  return { app: server, config, rootKey }
}

export function setup(headers: InjectHeaders, remoteAddress?: string, url = SETUP_URL) {
  return app!.inject({
    method: 'POST', url, headers, payload: { password: PASSWORD },
    ...(remoteAddress ? { remoteAddress } : {}),
  })
}

export async function mintKey(rootKey: string, payload: Record<string, unknown>) {
  const response = await app!.inject({
    method: 'POST', url: '/api/v1/keys', headers: { ...LAN, authorization: `Bearer ${rootKey}` }, payload,
  })
  expect(response.statusCode).toBe(200)
  return response.json() as { id: string; key: string; scopes: string[]; projectId: string | null }
}

/** Takes the root key's row away, leaving `apiKey` in config.yaml, and returns a live full-instance key. */
export async function loseRootKey(state: 'revoked' | 'deleted', rootKey: string) {
  const other = await mintKey(rootKey, { name: 'ci' })
  if (state === 'revoked') {
    const revoke = await app!.inject({
      method: 'POST', url: `/api/v1/keys/${DEFAULT_KEY_ID}/revoke`, headers: { ...LAN, authorization: `Bearer ${other.key}` },
    })
    expect(revoke.statusCode).toBe(200)
  } else {
    db!.delete(apiKeys).where(eq(apiKeys.id, DEFAULT_KEY_ID)).run()
  }
  return other
}

/** Authorization values from a caller who does not hold the configured root key. */
export function notTheConfiguredKey(liveKey: string) {
  return [`Bearer ${liveKey}`, `Bearer cnry_${crypto.randomBytes(16).toString('hex')}`, 'Bearer junk', '', undefined]
}

export async function createProject(rootKey: string) {
  const response = await app!.inject({
    method: 'PUT', url: '/api/v1/projects/acme', headers: { ...LAN, authorization: `Bearer ${rootKey}` },
    payload: { displayName: 'Acme', canonicalDomain: 'acme.example', country: 'US', language: 'en' },
  })
  expect(response.statusCode).toBe(201)
  return (response.json() as { id: string }).id
}

export function expectRefusedWithoutWrites(
  response: Awaited<ReturnType<typeof setup>>,
  config: CanonryConfig,
  error: { code: string; message: string },
  name?: string,
) {
  expect(response.statusCode, name).toBe(401)
  expect(response.json()).toEqual({ error })
  expect(response.cookies).toEqual([])
  expect(config.dashboardPasswordHash).toBeUndefined()
  expect(fs.existsSync(path.join(tmpDir, 'config.yaml'))).toBe(false)
  expect(db!.select().from(dashboardSessions).all()).toEqual([])
}

/** The cookie session from a setup or sign-in, resolved to the key it carries. */
export async function sessionKey(response: Awaited<ReturnType<typeof setup>>, headers: InjectHeaders) {
  const cookie = response.cookies.find(c => c.name === 'canonry_session')
  expect(cookie).toBeDefined()
  const self = await app!.inject({
    method: 'GET', url: '/api/v1/keys/self', headers: { ...headers, cookie: `canonry_session=${cookie!.value}` },
  })
  expect(self.statusCode).toBe(200)
  return self.json() as { id: string; scopes: string[]; projectId: string | null }
}

export async function setupAuditEntries(rootKey: string) {
  const history = await app!.inject({
    method: 'GET', url: '/api/v1/history', headers: { ...LAN, authorization: `Bearer ${rootKey}` },
  })
  expect(history.statusCode).toBe(200)
  return (history.json() as Array<Record<string, unknown>>)
    .filter(entry => entry.action === 'dashboard-password.created')
}

export async function restartFromDisk() {
  await app!.close()
  app = await createServer({
    config: loadConfig(), configPath: path.join(tmpDir, 'config.yaml'), db: db!, host: '0.0.0.0', logger: false,
    assetsDir: path.join(tmpDir, 'assets'),
  })
}
