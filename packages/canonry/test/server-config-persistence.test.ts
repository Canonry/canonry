import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse, stringify } from 'yaml'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, type DatabaseClient } from '@canonry/canonry-db'
import { getConfigPath, loadConfig, saveConfig, saveConfigPatch, type CanonryConfig } from '../src/config.js'
import * as rateGate from '../src/inspect-rate-gate.js'
import { createServer, waitForServerRuntimeStartup } from '../src/server.js'
import * as sitemaps from '../src/sitemap-parser.js'

// A server given a config built in memory (a test or development dashboard)
// must leave the operator's config.yaml alone. Its config writes used to patch
// `getConfigPath()` with the whole in-memory config: first-run password setup
// on a throwaway local dashboard replaced the operator's `apiUrl` and
// `dashboard` block, and every CLI call on the machine then failed.

// The comment and key order survive only while nothing rewrites the file.
const OPERATOR_CONFIG = [
  '# Operator config. A test or development server must never rewrite it.',
  'apiUrl: http://localhost:4100/canonry',
  'basePath: /canonry/',
  'database: /srv/canonry/data.db',
  'apiKey: cnry_operator00000000000000000000000',
  'dashboard:',
  '  showResourceLinks: false',
  '',
].join('\n')

const PASSWORD = 'a-long-enough-password'
const ROOT_KEY_ID = 'key_default'
const FIXTURE_HTML = '<!doctype html><html><head><title>canonry</title></head><body><div id="root"></div></body></html>'

describe('createServer config persistence', () => {
  let root: string
  let operatorConfigPath: string
  let app: Awaited<ReturnType<typeof createServer>> | undefined
  let db: DatabaseClient | undefined

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-config-persistence-'))
    const home = path.join(root, 'home')
    // No CANONRY_CONFIG_DIR, so the default config is ~/.canonry/config.yaml.
    vi.stubEnv('HOME', home)
    vi.stubEnv('CANONRY_CONFIG_DIR', undefined)
    vi.stubEnv('CANONRY_AGENT_DISABLED', '1')
    vi.stubEnv('DO_NOT_TRACK', '1')
    // The telemetry setting is an operator-key route.
    vi.stubEnv('CANONRY_OPERATOR_KEY_IDS', ROOT_KEY_ID)
    for (const key of ['CANONRY_BASE_PATH', 'CANONRY_TRUST_PROXY', 'CANONRY_PORT', 'CANONRY_DASHBOARD_REQUIRE_PASSWORD']) {
      vi.stubEnv(key, undefined)
    }
    operatorConfigPath = path.join(home, '.canonry', 'config.yaml')
    fs.mkdirSync(path.dirname(operatorConfigPath), { recursive: true })
    fs.writeFileSync(operatorConfigPath, OPERATOR_CONFIG, { mode: 0o600 })
  })

  afterEach(async () => {
    await app?.close()
    db?.$client.close()
    app = undefined
    db = undefined
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    fs.rmSync(root, { recursive: true, force: true })
  })

  /**
   * A throwaway local dashboard: scratch database and random root key. Its
   * config is built in memory unless it is handed a `configPath` or read back
   * from a file with `loadConfig` (`loadFrom`).
   */
  async function startDashboard(source: { configPath?: string, loadFrom?: string, readOnly?: boolean, dashboard?: CanonryConfig['dashboard'], wordpress?: CanonryConfig['wordpress'] } = {}) {
    const database = path.join(root, 'scratch.db')
    db = createTestDatabase(database)
    const apiKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id: ROOT_KEY_ID, name: 'default',
      keyHash: crypto.createHash('sha256').update(apiKey).digest('hex'),
      keyPrefix: apiKey.slice(0, 9), scopes: ['*'], createdAt: new Date().toISOString(),
    }).run()
    const assetsDir = path.join(root, 'assets')
    fs.mkdirSync(assetsDir, { recursive: true })
    fs.writeFileSync(path.join(assetsDir, 'index.html'), FIXTURE_HTML)
    let config: CanonryConfig = {
      apiUrl: 'http://127.0.0.1:47700',
      database,
      apiKey,
      dashboard: source.dashboard ?? { showResourceLinks: true },
      wordpress: source.wordpress,
    }
    if (source.loadFrom) {
      fs.mkdirSync(path.dirname(source.loadFrom), { recursive: true })
      fs.writeFileSync(source.loadFrom, stringify(config))
      if (source.readOnly) fs.chmodSync(source.loadFrom, 0o444)
      config = loadConfig(source.loadFrom)
    }
    app = await createServer({
      config, ...(source.configPath ? { configPath: source.configPath } : {}), db, logger: false, assetsDir,
    })
    // Background work starts once the server is listening.
    await app.listen({ port: 0, host: '127.0.0.1' })
    await waitForServerRuntimeStartup(app)
    return { authorization: `Bearer ${apiKey}` }
  }

  /** The first dashboard visit, password setup and sign-in, then settings writes. */
  async function useDashboard(authorization: string) {
    expect((await app!.inject({ method: 'GET', url: '/' })).statusCode).toBe(200)
    expect((await app!.inject({ method: 'GET', url: '/api/v1/session' })).json()).toMatchObject({ setupRequired: true })
    const setup = await app!.inject({ method: 'POST', url: '/api/v1/session/setup', payload: { password: PASSWORD } })
    expect(setup.json()).toEqual({ authenticated: true })
    const signIn = await app!.inject({ method: 'POST', url: '/api/v1/session', payload: { password: PASSWORD } })
    expect(signIn.json()).toEqual({ authenticated: true })

    const provider = await app!.inject({
      method: 'PUT', url: '/api/v1/settings/providers/openai', headers: { authorization }, payload: { apiKey: 'sk-test-openai' },
    })
    expect(provider.statusCode).toBe(200)
    const google = await app!.inject({
      method: 'PUT', url: '/api/v1/settings/google', headers: { authorization },
      payload: { clientId: 'google-client-id', clientSecret: 'google-client-secret' },
    })
    expect(google.statusCode).toBe(200)
  }

  it.each(['existing', 'new', 'read-only'])('keeps managed integrations across %s server config startup', async mode => {
    const file = path.join(root, 'managed', 'config.yaml')
    const dashboard: CanonryConfig['dashboard'] = { managedSweeps: true, managedRunKinds: ['ga-sync'] }
    const { authorization } = await startDashboard(mode === 'new'
      ? { configPath: file, dashboard }
      : { loadFrom: file, readOnly: mode === 'read-only', dashboard })
    if (mode === 'read-only') {
      expect(fs.statSync(file).mode & 0o777).toBe(0o444)
      expect(loadConfig(file).dashboard).toEqual(dashboard)
      return
    }
    if (mode === 'new') await useDashboard(authorization)
    expect(loadConfig(file).dashboard).toEqual({ managedSweeps: true, managedRunKinds: [], managedIntegrationKinds: ['ga-sync'] })
  })

  it('preserves current IndexNow keys across a delayed dashboard save', async () => {
    const file = path.join(root, 'indexnow', 'config.yaml')
    const { authorization } = await startDashboard({ loadFrom: file })
    const headers = { authorization }
    const project = '/api/v1/projects/one'
    const url = project + '/indexnow'
    const created = await app!.inject({ method: 'PUT', url: project, headers, payload: {
      displayName: 'One', canonicalDomain: 'one.example', country: 'US', language: 'en',
    } })
    expect(created.statusCode).toBe(201)
    const set = () => app!.inject({ method: 'PUT', url, headers, payload: { key: 'synthetic-one' } })
    expect((await set()).statusCode).toBe(200)
    const beforeMigration = loadConfig(file)
    expect((await app!.inject({ method: 'DELETE', url, headers })).json()).toEqual({ removed: true })
    saveConfig({ ...beforeMigration, dashboardPasswordHash: 'migrated' }, file)
    expect(loadConfig(file).indexnow?.keys).toEqual([])

    saveConfigPatch(beforeMigration, { configPath: file })
    expect(loadConfig(file).indexnow?.keys).toEqual([])
    const clear = (expected: CanonryConfig) => saveConfigPatch(
      { indexnow: { keys: [] } }, { configPath: file, expectedIndexNow: expected },
    )
    const sibling = { ...beforeMigration.indexnow!.keys![0]!, projectId: 'other', key: 'synthetic-two' }
    const edited = { ...beforeMigration, indexnow: { keys: [sibling] } }
    fs.writeFileSync(file, 'indexnow: [')
    expect(() => saveConfigPatch(beforeMigration, { configPath: file })).toThrow(expect.objectContaining({
      code: 'CONFLICT', details: expect.objectContaining({ reason: 'indexnow-config-invalid' }),
    }))
    expect((await set()).json().error).toMatchObject({ code: 'CONFLICT', details: { reason: 'indexnow-config-invalid' } })
    expect(fs.readFileSync(file, 'utf8')).toBe('indexnow: [')
    fs.writeFileSync(file, stringify(edited))
    expect(() => clear(beforeMigration)).toThrow(expect.objectContaining({
      code: 'CONFLICT', details: expect.objectContaining({ reason: 'indexnow-config-changed' }),
    }))
    expect((await set()).statusCode).toBe(200)
    expect(loadConfig(file).indexnow?.keys).toContainEqual(sibling)
    // Another writer removes this project's key while the server is running.
    fs.writeFileSync(file, stringify(edited))
    expect((await app!.inject({ method: 'GET', url, headers })).json().configured).toBe(false)
    clear(edited)
    expect(loadConfig(file).indexnow?.keys).toEqual([])
  })

  it('disconnects only the reviewed WordPress connection and keeps memory intact on a failed save', async () => {
    const file = path.join(root, 'wordpress', 'config.yaml')
    const first = {
      projectName: 'one', url: 'https://one.example', username: 'editor', appPassword: 'synthetic',
      defaultEnv: 'live' as const, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    }
    const { authorization } = await startDashboard({ loadFrom: file, wordpress: { connections: [first] } })
    const headers = { authorization }
    const url = '/api/v1/projects/one'
    const created = await app!.inject({ method: 'PUT', url, headers, payload: {
      displayName: 'One', canonicalDomain: 'one.example', country: 'US', language: 'en',
    } })
    expect(created.statusCode).toBe(201)
    const disconnect = () => app!.inject({ method: 'DELETE', url: url + '/wordpress/disconnect', headers })
    const original = parse(fs.readFileSync(file, 'utf8')) as CanonryConfig
    const second = { ...first, projectName: 'two', url: 'https://two.example/' }
    for (const [content, reason] of [
      ['wordpress: [', 'wordpress-config-invalid'],
      [stringify({ ...original, wordpress: { connections: [{ ...first, username: 'replacement' }] } }), 'wordpress-connection-changed'],
    ] as const) {
      fs.writeFileSync(file, content)
      expect((await disconnect()).json().error).toMatchObject({ code: 'CONFLICT', details: { reason } })
      expect(fs.readFileSync(file, 'utf8')).toBe(content)
    }
    fs.writeFileSync(file, stringify({ ...original, apiUrl: 'https://updated.example', wordpress: { connections: [first, second] } }))
    expect((await disconnect()).statusCode).toBe(204)
    expect(parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
      apiUrl: 'https://updated.example', wordpress: { connections: [second] },
    })
  })

  it('discards late WordPress verification after a disconnect, replacement or project recreation', async () => {
    const file = path.join(root, 'wordpress', 'config.yaml')
    const headers = await startDashboard({ loadFrom: file })
    const project = '/api/v1/projects/one'
    const create = () => app!.inject({ method: 'PUT', url: project, headers, payload: {
      displayName: 'One', canonicalDomain: 'one.example', country: 'US', language: 'en',
    } })
    expect((await create()).statusCode).toBe(201)
    const wp = await import('@canonry/canonry-integration-wordpress')
    const site = { url: 'http://127.0.0.1', reachable: true, pageCount: 1, version: '6.8.1', plugins: [] }
    const verify = vi.spyOn(wp, 'verifyWordpressConnection').mockResolvedValue(site)
    const status = vi.spyOn(wp, 'getSiteStatus').mockResolvedValue(site)
    const connect = async (username: string, route = 'connect') => app!.inject({
      method: 'POST', url: project + '/wordpress/' + route, headers,
      payload: { url: site.url, username, appPassword: 'synthetic' },
    })
    const disconnect = async () => {
      const res = await app!.inject({ method: 'DELETE', url: project + '/wordpress/disconnect', headers })
      expect(res.statusCode).toBe(204)
    }
    const delayed = async (during: () => Promise<void>, route = 'connect') => {
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      verify.mockImplementationOnce(async () => {
        entered.resolve()
        await release.promise
        return site
      })
      const pending = connect('editor', route)
      await entered.promise
      try {
        await during()
      } finally {
        release.resolve()
      }
      return pending
    }
    const changed = { code: 'CONFLICT', details: { reason: 'wordpress-connection-changed' } }
    const saved = () => loadConfig(file).wordpress?.connections ?? []
    try {
      expect((await connect('editor')).statusCode).toBe(200)
      // A dashboard password migration started before verification finished.
      const beforeMigration = loadConfig(file)
      expect((await delayed(disconnect)).json().error).toMatchObject(changed)
      saveConfig({ ...beforeMigration, dashboardPasswordHash: 'migrated' }, file)
      expect(saved()).toEqual([])

      const absentAgain = await delayed(async () => {
        expect((await connect('editor')).statusCode).toBe(200)
        await disconnect()
      })
      expect(absentAgain.json().error).toMatchObject(changed)
      expect(saved()).toEqual([])

      const recreated = await delayed(async () => {
        expect((await app!.inject({ method: 'DELETE', url: project, headers })).statusCode).toBe(204)
        expect((await create()).statusCode).toBe(201)
      })
      expect(recreated.json().error).toMatchObject(changed)
      expect(saved()).toEqual([])

      const sibling = {
        projectName: 'two', url: 'https://two.example', username: 'other', appPassword: 'synthetic',
        defaultEnv: 'live', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
      }
      const allowed = await delayed(async () => {
        const config = parse(fs.readFileSync(file, 'utf8')) as CanonryConfig
        fs.writeFileSync(file, stringify({ ...config, wordpress: { connections: [sibling] } }))
      })
      expect(allowed.statusCode).toBe(200)
      expect(saved()).toMatchObject([sibling, { projectName: 'one', username: 'editor' }])
      const onboard = await delayed(async () => {
        expect((await connect('replacement')).statusCode).toBe(200)
      }, 'onboard')
      expect(onboard.json().steps).toMatchObject([{ name: 'connect', status: 'failed' }])
      expect(saved()).toMatchObject([sibling, { projectName: 'one', username: 'replacement' }])
    } finally {
      verify.mockRestore()
      status.mockRestore()
    }
  })

  it('rejects another Amplitude account after a YAML edit and restart until a verified reconnect', async () => {
    const file = path.join(root, 'analytics', 'config.yaml')
    const headers = await startDashboard({ loadFrom: file })
    const project = '/api/v1/projects/site'
    const url = project + '/web-analytics'
    const created = await app!.inject({ method: 'PUT', url: project, headers, payload: {
      displayName: 'Site', canonicalDomain: 'site.example', country: 'US', language: 'en',
    } })
    expect(created.statusCode).toBe(201)
    const fetch = vi.fn(async (input: string) => {
      const request = new URL(input)
      if (request.pathname.endsWith('/events/list')) return Response.json({ data: [{ value: '[Amplitude] Page Viewed' }] })
      const date = (key: string) => Date.parse(request.searchParams.get(key)!.replace(/^(....)(..)(..)$/, '$1-$2-$3'))
      const xValues = []
      for (let day = date('start'); day <= date('end'); day += 86_400_000) xValues.push(new Date(day).toISOString().slice(0, 10))
      const grouped = request.searchParams.get('e')!.includes('group_by')
      return Response.json({ data: { xValues, seriesLabels: grouped ? [] : [0], series: grouped ? [] : [xValues.map(() => 123)] } })
    })
    vi.stubGlobal('fetch', fetch)
    const connect = (apiKey: string) => app!.inject({ method: 'POST', url: url + '/connect', headers,
      payload: { provider: 'amplitude', credentials: { apiKey, secretKey: 'synthetic-secret' } },
    })
    const sync = (days = 1) => app!.inject({ method: 'POST', url: url + '/sync', headers, payload: { days } })
    const restart = async (yaml: string) => {
      await app!.close()
      fs.writeFileSync(file, yaml)
      app = await createServer({ config: loadConfig(file), db: db!, logger: false })
    }
    const disconnected = fs.readFileSync(file, 'utf8')
    const report = () => app!.inject({ method: 'GET', url: url + '/ai-referrals?window=all', headers })
    const status = () => app!.inject({ method: 'GET', url: url + '/status', headers })
    expect((await connect('account-a')).statusCode).toBe(200)
    expect((await sync()).statusCode).toBe(200)
    expect((await report()).json()).toMatchObject({ totals: { siteTotal: 123 }, lastSyncedAt: expect.any(String) })
    const accountA = fs.readFileSync(file, 'utf8')
    await restart(accountA.replace('account-a', 'account-b'))
    fetch.mockClear()
    const refused = { error: { code: 'CONFLICT', details: { reason: 'web-analytics-connection-changed' } } }
    expect((await report()).json()).toMatchObject(refused)
    expect((await status()).json()).toMatchObject(refused)
    expect((await sync()).json()).toMatchObject(refused)
    expect(fetch).not.toHaveBeenCalled()
    expect((await connect('account-b')).json()).toMatchObject({ clearedStoredData: true, connection: { lastSync: null } })
    expect((await report()).json()).toMatchObject({ measuredDays: 0, lastSyncedAt: null })
    expect((await sync(3)).statusCode).toBe(200)
    expect((await status()).json()).toMatchObject({ connections: [{ lastSync: { status: 'completed' } }] })
    await restart(disconnected)
    expect.soft((await report()).json()).toMatchObject(refused)

    // A complete backup has a valid binding, but it cannot claim B's days.
    await restart(accountA)
    expect((await report()).json()).toMatchObject({ measuredDays: 0 })
    expect((await sync()).statusCode).toBe(200)
    expect((await report()).json()).toMatchObject({ measuredDays: 1, totals: { siteTotal: 123 } })
    await restart(disconnected)
    expect((await report()).json()).toMatchObject(refused)
  })

  it('edits only the current web analytics connection and preserves on-disk siblings', async () => {
    const file = path.join(root, 'analytics', 'config.yaml')
    const { authorization } = await startDashboard({ loadFrom: file })
    const headers = { authorization }
    const url = '/api/v1/projects/site'
    const created = await app!.inject({ method: 'PUT', url, headers, payload: {
      displayName: 'Site', canonicalDomain: 'site.example', country: 'US', language: 'en',
    } })
    expect(created.statusCode).toBe(201)
    const other = await app!.inject({ method: 'PUT', url: '/api/v1/projects/other', headers, payload: {
      displayName: 'Other', canonicalDomain: 'other.example', country: 'US', language: 'en',
    } })
    expect(other.statusCode).toBe(201)
    const original = parse(fs.readFileSync(file, 'utf8')) as CanonryConfig
    const first = {
      revision: crypto.randomUUID(),
      projectId: created.json<{ id: string }>().id, projectName: 'site', provider: 'amplitude', targetKey: 'harbor',
      credentials: { apiKey: 'synthetic-key', secretKey: 'synthetic-secret' }, settings: { region: 'us' },
      connectedAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    }
    const sibling = { ...first, revision: crypto.randomUUID(), targetKey: 'bay', credentials: { ...first.credentials, apiKey: 'other-key' } }
    const otherAccount = { ...sibling, revision: crypto.randomUUID(), projectId: other.json<{ id: string }>().id, projectName: 'other' }
    const saved = (connections: typeof first[]) => stringify({ ...original, webAnalytics: { connections } })
    fs.writeFileSync(file, saved([first, otherAccount]))
    await app!.close()
    app = await createServer({ config: loadConfig(file), db: db!, logger: false })
    const disconnect = () => app!.inject({ method: 'DELETE', url: url + '/web-analytics/connections/amplitude?targetKey=harbor', headers })
    const snapshot = { ...original, webAnalytics: { connections: [first] } }
    const saveSnapshot = () => saveConfigPatch(snapshot, { configPath: file })
    for (const [content, reason] of [
      ['webAnalytics: [', 'web-analytics-config-invalid'],
      [saved([{ ...first, credentials: sibling.credentials }]), 'web-analytics-connection-changed'],
    ] as const) {
      fs.writeFileSync(file, content)
      expect.soft((await disconnect()).json()).toMatchObject({ error: { code: 'CONFLICT', details: { reason } } })
      if (reason === 'web-analytics-config-invalid') {
        const invalid = expect.objectContaining({ code: 'CONFLICT', details: expect.objectContaining({ reason }) })
        expect(saveSnapshot).toThrow(invalid)
        expect(() => saveConfig(snapshot, file)).toThrow(invalid)
      }
      expect.soft(fs.readFileSync(file, 'utf8')).toBe(content)
    }
    // A manual key edit retained the old revision. Saving another project
    // must not authorize the replacement to inherit that revision's runs.
    const changed = { ...first, credentials: { ...first.credentials, apiKey: 'manual-replacement' } }
    fs.writeFileSync(file, saved([changed, sibling, otherAccount]))
    const status = () => app!.inject({ method: 'GET', url: url + '/web-analytics/status', headers })
    const refused = { error: { code: 'CONFLICT', details: { reason: 'web-analytics-connection-changed' } } }
    expect.soft((await status()).json()).toMatchObject(refused)
    const removeOther = await app!.inject({
      method: 'DELETE', url: '/api/v1/projects/other/web-analytics/connections/amplitude?targetKey=bay', headers,
    })
    expect(removeOther.json()).toMatchObject({ disconnected: true })
    expect.soft((await status()).json()).toMatchObject(refused)
    expect.soft((await disconnect()).json()).toMatchObject(refused)
    expect(loadConfig(file).webAnalytics?.connections).toEqual([changed, sibling])
    // A stale Property cannot make a healthy sibling lose its own report.
    const report = (target: string) => app!.inject({
      method: 'GET', url: url + '/web-analytics/ai-referrals?provider=amplitude&targetKey=' + target, headers,
    })
    expect((await report('harbor')).json()).toMatchObject(refused)
    expect((await report('bay')).statusCode).toBe(200)
    // Both possible identities must block duplicate connections until reconciled.
    const fetch = vi.fn(async () => new Response(null, { status: 400 }))
    vi.stubGlobal('fetch', fetch)
    for (const source of [first, changed]) {
      const duplicate = await app!.inject({
        method: 'POST', url: url + '/web-analytics/connect', headers,
        payload: { provider: 'amplitude', credentials: source.credentials, settings: source.settings },
      })
      expect(duplicate.json()).toMatchObject({
        error: { code: 'VALIDATION_ERROR', details: { reason: 'web-analytics-source-already-connected' } },
      })
    }
    expect(fetch).not.toHaveBeenCalled()
    fs.writeFileSync(file, saved([first, sibling]))
    // An unrelated server operation can save a snapshot from before the sibling was added.
    saveSnapshot()
    saveConfig(snapshot, file)
    expect((await disconnect()).json()).toMatchObject({ disconnected: true })
    expect(loadConfig(file).webAnalytics?.connections).toEqual([sibling])
    expect((await status()).json<{ connections: unknown[] }>().connections).toMatchObject([{ targetKey: 'bay' }])
    const removeProject = () => app!.inject({ method: 'DELETE', url, headers })
    const valid = loadConfig(file)
    fs.writeFileSync(file, stringify({ ...valid, indexnow: { keys: 'invalid' } }))
    expect((await removeProject()).json().error).toMatchObject({
      code: 'CONFLICT', details: { reason: 'indexnow-config-invalid' },
    })
    expect(loadConfig(file).webAnalytics?.connections).toEqual([sibling])
    fs.writeFileSync(file, stringify(valid))
    expect((await app!.inject({ method: 'PUT', url: url + '/indexnow', headers, payload: { key: 'synthetic-one' } })).statusCode).toBe(200)
    db!.$client.exec(`CREATE TRIGGER reject_analytics_delete BEFORE DELETE ON projects
      BEGIN SELECT RAISE(ABORT, 'failed delete'); END;`)
    expect((await removeProject()).statusCode).toBe(500)
    expect(loadConfig(file).webAnalytics?.connections).toEqual([sibling])
    expect(loadConfig(file).indexnow?.keys).toMatchObject([{ projectId: first.projectId, key: 'synthetic-one' }])
    db!.$client.exec('DROP TRIGGER reject_analytics_delete')
    expect((await removeProject()).statusCode).toBe(204)
    expect(loadConfig(file).webAnalytics).toBeUndefined()
    expect(loadConfig(file).indexnow?.keys).toEqual([])
  })

  it('reads social accounts from the file, keeps them through unrelated saves and removes them with their project', async () => {
    const file = path.join(root, 'social', 'config.yaml')
    const { authorization } = await startDashboard({ loadFrom: file })
    const headers = { authorization }
    const url = '/api/v1/projects/site'
    const created = await app!.inject({ method: 'PUT', url, headers, payload: {
      displayName: 'Site', canonicalDomain: 'site.example', country: 'US', language: 'en',
    } })
    const original = parse(fs.readFileSync(file, 'utf8')) as CanonryConfig
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: '111', name: 'Site Page' })))
    const connected = await app!.inject({
      method: 'POST', url: url + '/social-stats/connect', headers,
      payload: { platform: 'facebook', accountId: '111', credentials: { accessToken: 'synthetic-key' } },
    })
    expect(connected.statusCode).toBe(200)
    const [page] = loadConfig(file).socialStats!.connections!
    expect(page).toMatchObject({ projectId: created.json<{ id: string }>().id, accountId: '111', credentials: { accessToken: 'synthetic-key' } })

    // An operator adds another project's account by hand, then an older snapshot is saved.
    const byHand = { ...page!, projectId: 'other-project', accountId: '222' }
    fs.writeFileSync(file, stringify({ ...loadConfig(file), socialStats: { connections: [page, byHand] } }))
    saveConfigPatch(original, { configPath: file })
    saveConfig(original, file)
    saveConfig({ ...original, socialStats: { connections: [] } }, file)
    expect(loadConfig(file).socialStats?.connections).toEqual([page, byHand])

    const valid = fs.readFileSync(file, 'utf8')
    const broken = stringify({ ...loadConfig(file), socialStats: { connections: 'invalid' } })
    fs.writeFileSync(file, broken)
    const removeProject = () => app!.inject({ method: 'DELETE', url, headers })
    for (const refused of [await app!.inject({ method: 'GET', url: url + '/social-stats/status', headers }), await removeProject()]) {
      expect(refused.json()).toMatchObject({ error: { code: 'CONFLICT', details: { reason: 'social-stats-config-invalid' } } })
    }
    expect(fs.readFileSync(file, 'utf8')).toBe(broken)
    fs.writeFileSync(file, 'socialStats: [')
    const stale = { ...original, socialStats: { connections: [page!] } }
    const invalid = expect.objectContaining({ details: expect.objectContaining({ reason: 'social-stats-config-invalid' }) })
    expect(() => saveConfig(stale, file)).toThrow(invalid)
    expect(() => saveConfigPatch(stale, { configPath: file })).toThrow(invalid)

    fs.writeFileSync(file, valid)
    db!.$client.exec(`CREATE TRIGGER reject_social_delete BEFORE DELETE ON projects
      BEGIN SELECT RAISE(ABORT, 'failed delete'); END;`)
    expect((await removeProject()).statusCode).toBe(500)
    expect(loadConfig(file).socialStats?.connections).toEqual(expect.arrayContaining([page, byHand]))
    db!.$client.exec('DROP TRIGGER reject_social_delete')
    expect((await removeProject()).statusCode).toBe(204)
    expect(loadConfig(file).socialStats?.connections).toEqual([byHand])
  })

  it.each(['disconnect', 'project delete', 'startup'] as const)(
    'removes Webflow credentials durably during %s and preserves the other project',
    async operation => {
      const configPath = path.join(root, 'webflow-instance', 'config.yaml')
      const { authorization } = await startDashboard({ loadFrom: configPath })
      const headers = { authorization }
      const first = 'webflow-first'
      const second = 'webflow-second'
      const connections = []
      for (const projectName of [first, second]) {
        const url = `/api/v1/projects/${projectName}`
        const created = await app!.inject({ method: 'PUT', url, headers, payload: {
          displayName: projectName, canonicalDomain: `${projectName}.example.com`, country: 'US', language: 'en',
        } })
        expect(created.statusCode).toBe(201)
        const { id } = created.json<{ id: string }>()
        expect(id).toBeTruthy()
        connections.push({
          projectName,
          projectId: id,
          siteId: `site-${projectName}`,
          token: `canary-${projectName}`,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
          lastReadAt: null,
          lastWriteAt: null,
          mappedCollection: null,
          writeScopeLastUsedAt: {},
        })
      }

      const restart = async () => {
        await app!.close()
        app = await createServer({ config: loadConfig(configPath), db: db!, logger: false })
      }
      const readFileConfig = () => parse(fs.readFileSync(configPath, 'utf8')) as CanonryConfig
      const remove = (projectName: string) => app!.inject({
        method: 'DELETE', headers, url: `/api/v1/projects/${projectName}`
          + (operation === 'disconnect' ? '/webflow/disconnect' : ''),
      })

      if (operation === 'startup') {
        // A new project has inherited the deleted project's name.
        connections[0]!.projectId = 'deleted-project-id'
      }
      fs.writeFileSync(configPath, stringify({ ...readFileConfig(), webflow: { connections } }))
      await restart()
      // The server must not overwrite another setting changed after it loaded.
      const dashboard = { showResourceLinks: false }
      fs.writeFileSync(configPath, stringify({ ...readFileConfig(), dashboard }))

      if (operation === 'project delete') {
        db!.$client.exec(`CREATE TRIGGER reject_project_delete BEFORE DELETE ON projects
          BEGIN SELECT RAISE(ABORT, 'test project deletion failure'); END;`)
        expect((await remove(first)).statusCode).toBe(500)
        expect(readFileConfig().webflow?.connections).toEqual(connections)
        db!.$client.exec('DROP TRIGGER reject_project_delete')
      }
      if (operation !== 'startup') expect((await remove(first)).statusCode).toBe(204)
      expect(readFileConfig().webflow?.connections).toEqual([connections[1]])
      expect((await remove(second)).statusCode).toBe(204)
      const saved = readFileConfig()
      expect(saved).not.toHaveProperty('webflow')
      expect(saved.dashboard).toEqual(dashboard)
      expect(fs.readFileSync(configPath, 'utf8')).not.toContain('canary-webflow-')

      await restart()
      for (const projectName of [first, second]) {
        const resp = await app!.inject({
          method: 'GET', headers, url: `/api/v1/projects/${projectName}/webflow/status`,
        })
        const deleted = operation === 'project delete' || (operation === 'startup' && projectName === second)
        expect(resp.statusCode).toBe(deleted ? 404 : 200)
        if (!deleted) expect(resp.json()).toEqual({ status: 'not_connected', connected: false, projectName })
      }
    },
  )

  it('never writes the operator config.yaml for a config built in memory', async () => {
    // The file a server with no config path of its own used to write.
    expect(getConfigPath()).toBe(operatorConfigPath)
    const { authorization } = await startDashboard()
    await useDashboard(authorization)
    expect(fs.readFileSync(operatorConfigPath, 'utf8')).toBe(OPERATOR_CONFIG)

    // The telemetry preference lives in the operator's file, so this server refuses it.
    const telemetry = await app!.inject({
      method: 'PUT', url: '/api/v1/telemetry', headers: { authorization }, payload: { enabled: false },
    })
    expect(telemetry.statusCode).toBe(501)
    expect(fs.readFileSync(operatorConfigPath, 'utf8')).toBe(OPERATOR_CONFIG)

    // The changes still apply to this server, in memory.
    const settings = await app!.inject({ method: 'GET', url: '/api/v1/settings', headers: { authorization } })
    expect(settings.json().providers).toContainEqual(expect.objectContaining({ name: 'openai', configured: true }))
  })

  it('requires another upload when saving a Cloud Run key fails', async () => {
    const configPath = path.join(root, 'config.yaml')
    const headers = await startDashboard({ loadFrom: configPath })
    const projectUrl = '/api/v1/projects/traffic'
    const project = await app!.inject({
      method: 'PUT', url: projectUrl, headers,
      payload: { displayName: 'Traffic', canonicalDomain: 'example.test', country: 'US', language: 'en' },
    })
    expect(project.statusCode).toBe(201)
    const url = `${projectUrl}/traffic/connect/cloud-run`
    const target = { gcpProjectId: 'hosting', serviceName: 'web' }
    const keyJson = JSON.stringify({ client_email: 'test@example.test', private_key: 'fixture-only' })
    // The atomic rename cannot replace a directory, including when CI runs as root.
    fs.renameSync(configPath, configPath + '.saved')
    fs.mkdirSync(configPath)
    const upload = await app!.inject({ method: 'POST', url, headers, payload: { ...target, keyJson } })
    expect(upload.statusCode).toBe(500)
    fs.rmdirSync(configPath)
    fs.renameSync(configPath + '.saved', configPath)
    const retry = await app!.inject({ method: 'POST', url, headers, payload: target })
    expect(retry.statusCode).toBe(400)
    expect(retry.json().error.details.reason).toBe('cloud-run-credential-required')
    const saved = await app!.inject({ method: 'POST', url, headers, payload: { ...target, keyJson } })
    expect(saved.statusCode).toBe(200)
    expect(loadConfig(configPath).cloudRun?.connections?.[0]).toMatchObject({ projectId: project.json().id, ...target })
  })

  it('keeps the previous Bing site live when persisting a site change fails', async () => {
    const configPath = path.join(root, 'server', 'config.yaml')
    const headers = await startDashboard({ loadFrom: configPath })
    const url = '/api/v1/projects/search'
    const project = await app!.inject({ method: 'PUT', url, headers, payload: { displayName: 'Search', canonicalDomain: 'example.test', country: 'US', language: 'en' } })
    expect(project.statusCode).toBeLessThan(300)
    const oldSite = 'https://example.test/'
    const newSite = 'https://www.example.test/'
    const bing = await import('@canonry/canonry-integration-bing')
    const discovery = vi.spyOn(bing, 'getSites').mockResolvedValue([{ Url: oldSite, IsVerified: true }, { Url: newSite, IsVerified: true }])
    try {
      const connect = await app!.inject({ method: 'POST', url: url + '/bing/connect', headers, payload: { apiKey: 'fixture' } })
      expect(connect.statusCode).toBe(200)
      const select = (siteUrl: string) => app!.inject({ method: 'POST', url: url + '/bing/set-site', headers, payload: { siteUrl } })
      expect((await select(oldSite)).statusCode).toBe(200)
      fs.renameSync(configPath, configPath + '.saved')
      fs.mkdirSync(configPath)
      expect((await select(newSite)).statusCode).toBe(500)
      const status = await app!.inject({ method: 'GET', url: url + '/bing/status', headers })
      expect(status.json().siteUrl).toBe(oldSite)
      fs.rmdirSync(configPath)
      fs.renameSync(configPath + '.saved', configPath)
      expect((await select(newSite)).statusCode).toBe(200)
      expect(loadConfig(configPath).bing?.connections?.[0]?.siteUrl).toBe(newSite)
    } finally {
      discovery.mockRestore()
    }
  })

  it('saves provider credentials before they go live, and the last disconnect leaves none in the file', async () => {
    const [ga, ads, vercel, wordpress] = await Promise.all([
      import('../../integration-google-analytics/src/index.js'), import('@canonry/canonry-integration-openai-ads'),
      import('../../integration-vercel/src/index.js'), import('../../integration-wordpress-traffic/src/index.js'),
    ])
    const emptyPage = { events: [], rawEntryCount: 0, skippedEntryCount: 0, hasMore: false, endpoint: 'https://logs.example' }
    const checks = [
      vi.spyOn(ga, 'verifyConnection').mockResolvedValue(true),
      vi.spyOn(ads, 'getAdAccount').mockResolvedValue({
        id: 'act', status: 'active', name: 'Fixture', currency_code: 'USD', timezone: 'UTC', url: null,
      }),
      vi.spyOn(vercel, 'listVercelTrafficEvents').mockResolvedValue(emptyPage),
      vi.spyOn(wordpress, 'listWordpressTrafficEvents').mockResolvedValue(emptyPage),
    ]
    onTestFinished(() => { for (const check of checks) check.mockRestore() })

    const file = path.join(root, 'credentials', 'config.yaml')
    const headers = await startDashboard({ loadFrom: file })
    const send = async (method: 'DELETE' | 'POST' | 'PUT', url: string, payload?: object) =>
      (await app!.inject({ method, url: '/api/v1/' + url, headers, payload })).statusCode
    const saved = () => parse(fs.readFileSync(file, 'utf8')) as Record<string, { connections: unknown[] } | undefined>
    for (const name of ['one', 'two']) {
      expect(await send('PUT', `projects/${name}`, {
        displayName: name, canonicalDomain: `${name}.example`, country: 'US', language: 'en',
      })).toBe(201)
    }
    const queue = (apiToken: string) => ({
      deliveryMode: 'queue-pull', accountId: 'account', queueId: 'queue', queueName: 'canonry', retentionSeconds: 86_400, apiToken,
    })

    // The database refuses the first Cloudflare source, so its token leaves the file again.
    db!.$client.exec(`CREATE TRIGGER reject_source BEFORE INSERT ON traffic_sources
      BEGIN SELECT RAISE(ABORT, 'test source failure'); END;`)
    expect(await send('POST', 'projects/one/traffic/connect/cloudflare', queue('canary-refused'))).toBe(500)
    expect(saved()).not.toHaveProperty('cloudflareTraffic')
    db!.$client.exec('DROP TRIGGER reject_source')

    // Traffic sources have no disconnect route.
    const kinds: { section: string; connect: string; body: (secret: string) => object; disconnect?: string; status?: string }[] = [
      {
        section: 'ga4', connect: 'ga/connect', disconnect: 'ga/disconnect', status: 'ga/status',
        body: secret => ({ propertyId: '123', keyJson: JSON.stringify({ client_email: 'reader@example.test', private_key: secret }) }),
      },
      { section: 'openaiAds', connect: 'ads/connect', disconnect: 'ads/connection', status: 'ads/status', body: apiKey => ({ apiKey }) },
      { section: 'vercelTraffic', connect: 'traffic/connect/vercel', body: token => ({ projectId: 'prj', teamId: 'team', token }) },
      {
        section: 'wordpressTraffic', connect: 'traffic/connect/wordpress',
        body: applicationPassword => ({ baseUrl: 'https://8.8.8.8', username: 'reader', applicationPassword }),
      },
      { section: 'cloudflareTraffic', connect: 'traffic/connect/cloudflare', body: queue },
    ]
    for (const { section, connect, body, disconnect, status } of kinds) {
      expect(await send('POST', `projects/one/${connect}`, body('canary-one')), section).toBe(200)
      expect(await send('POST', `projects/two/${connect}`, body('canary-two')), section).toBe(200)
      const before = saved()[section]!
      expect(before.connections, section).toMatchObject([{ projectName: 'one' }, { projectName: 'two' }])

      // The atomic rename cannot replace a directory, including when CI runs as root.
      fs.renameSync(file, file + '.saved')
      fs.mkdirSync(file)
      expect(await send('POST', `projects/one/${connect}`, body('canary-unsaved')), section).toBe(500)
      if (disconnect) expect(await send('DELETE', `projects/one/${disconnect}`), section).toBe(500)
      fs.rmdirSync(file)
      fs.renameSync(file + '.saved', file)
      // This setting writes the whole running config, so the file shows which credentials are live.
      expect(await send('PUT', 'settings/google', { clientId: 'id', clientSecret: 'secret' })).toBe(200)
      expect(saved()[section]).toEqual(before)

      if (!disconnect) continue
      expect((await app!.inject({ url: `/api/v1/projects/one/${status}`, headers })).json(), section).toMatchObject({ connected: true })
      expect(await send('DELETE', `projects/one/${disconnect}`), section).toBeLessThan(300)
      expect(saved()[section]).toEqual({ connections: [before.connections[1]] })
      expect(await send('DELETE', `projects/two/${disconnect}`), section).toBeLessThan(300)
      expect(saved()).not.toHaveProperty(section)

      // A later save of the whole config leaves alone what somebody wrote into the file by hand.
      fs.appendFileSync(file, stringify({ [section]: before }))
      expect(await send('PUT', 'settings/google', { clientId: 'id', clientSecret: 'secret' })).toBe(200)
      expect(saved()[section]).toEqual(before)
    }
  })

  it('keeps the Bing app, a sign-in and the tokens its jobs renew in the file its config came from', async () => {
    const configPath = path.join(root, 'server', 'config.yaml')
    const headers = await startDashboard({ loadFrom: configPath })
    const url = '/api/v1/projects/search'
    // The domain's connection serves both projects, and `search` makes it.
    const siblingUrl = '/api/v1/projects/sibling'
    for (const project of [url, siblingUrl]) {
      await app!.inject({ method: 'PUT', url: project, headers, payload: { displayName: 'Search', canonicalDomain: 'example.test', country: 'US', language: 'en' } })
    }
    const settings = async () => (await app!.inject({ method: 'GET', url: '/api/v1/settings', headers })).json().bing
    const saved = () => loadConfig(configPath).bing!.connections![0]!

    // A client that could not be saved is not used, and the secret is never sent back.
    const redirectUri = 'http://canonry.localhost:47700/api/v1/bing/callback'
    const client = { clientId: 'bing-client-id', clientSecret: 'bing-client-secret' }
    const save = (payload: object) => app!.inject({ method: 'PUT', url: '/api/v1/settings/bing', headers, payload })
    fs.renameSync(configPath, configPath + '.saved')
    fs.mkdirSync(configPath)
    expect((await save(client)).statusCode).toBe(500)
    expect(await settings()).toEqual({ configured: false, sharedKey: false, oauth: { configured: false, redirectUri, oneClick: 'ready' } })
    fs.rmdirSync(configPath)
    fs.renameSync(configPath + '.saved', configPath)
    expect((await save(client)).json()).toEqual({ configured: false, sharedKey: false, oauth: { configured: true, redirectUri, oneClick: 'ready' } })
    expect((await save({ apiKey: 'fixture' })).json()).toEqual({ configured: true, sharedKey: true, oauth: { configured: true, redirectUri, oneClick: 'ready' } })
    expect(await settings()).toEqual({ configured: true, sharedKey: true, oauth: { configured: true, redirectUri, oneClick: 'ready' } })
    expect(loadConfig(configPath).bing).toEqual({ ...client, apiKey: 'fixture' })

    // Every token is due for renewal at once. The person takes the access back when a job reads the first data.
    let issued = 0
    let ended = false
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const method = new URL(String(input)).pathname.split('/').pop()
      if (method === 'token') {
        const signsIn = new URLSearchParams(String(init?.body)).get('grant_type') === 'authorization_code'
        if (ended && !signsIn) return Response.json({ error: 'invalid_grant' }, { status: 400 })
        ended = false
        issued += 1
        return Response.json({ access_token: `access-${issued}`, token_type: 'bearer', expires_in: 1, refresh_token: `refresh-${issued}` })
      }
      if (method === 'GetUserSites') {
        return Response.json({ d: [{ Url: 'https://example.test/', IsVerified: true, AuthenticationCode: 'account' }] })
      }
      ended = true
      return Response.json({ ErrorCode: 18, Message: 'ERROR!!! InvalidToken' }, { status: 400 })
    })
    // Bing jobs wait two seconds before each call, and an inspection reads the site's sitemap first.
    const pacing = vi.spyOn(rateGate, 'sharedRateGate').mockReturnValue({ take: async () => {} })
    const sitemap = vi.spyOn(sitemaps, 'fetchAndParseSitemap').mockResolvedValue(['https://example.test/page'])
    const signIn = async () => {
      const started = await app!.inject({ method: 'POST', url: url + '/bing/oauth/connect', headers })
      const state = new URL(started.json().authUrl).searchParams.get('state')!
      const back = await app!.inject({ method: 'GET', url: '/api/v1/bing/callback', query: { code: 'code', state }, headers: { host: 'canonry.localhost:47700' } })
      expect(back.statusCode).toBe(200)
    }
    const cause = 'The Bing sign-in ended.'
    const again = 'Sign in again. From the CLI: `canonry bing connect search --sign-in`.'
    const elsewhere = 'Reconnect Bing Webmaster Tools from the project that made the connection, which is another project with this domain.'
    /** A job renews the sign-in, loses it, and fails with the reason and what its own project can do. */
    const job = async (route: string, repair: string) => {
      const before = saved()
      const queued = await app!.inject({ method: 'POST', url: route, headers, payload: {} })
      const run = () => app!.inject({ method: 'GET', url: `/api/v1/runs/${queued.json().id}`, headers })
      await vi.waitFor(async () => expect((await run()).json()).toMatchObject({ status: 'failed', error: expect.anything() }))
      expect(JSON.stringify((await run()).json())).toContain(`${cause} ${repair}`)
      // A renewal is not a new connection, so nothing else in the record moves.
      expect(saved()).toEqual({ ...before, oauth: {
        ...before.oauth, accessToken: `access-${issued}`, tokenExpiresAt: expect.any(String),
      } })
      expect(saved().oauth!.accessToken).not.toBe(before.oauth!.accessToken)
    }
    try {
      await signIn()
      expect(saved()).toMatchObject({ domain: 'example.test', siteUrl: 'https://example.test/', oauth: { accessToken: 'access-1', refreshToken: 'refresh-1' } })
      expect((await app!.inject({ method: 'GET', url: url + '/bing/status', headers })).json()).toMatchObject({ connected: true, authMethod: 'oauth' })
      expect((await app!.inject({ method: 'GET', url: url + '/bing/sites', headers })).json()).toEqual({ sites: [{ url: 'https://example.test/', verified: true }] })
      // Bing refuses the refresh token that it sends with a renewal, so the first one stays.
      expect(saved().oauth).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-1' })
      await job(url + '/bing/sync', again)
      // A route and doctor say the same as the job, each project with its own way back.
      for (const [project, repair] of [[url, again], [siblingUrl, elsewhere]] as const) {
        const sites = await app!.inject({ method: 'GET', url: project + '/bing/sites', headers })
        expect(sites.statusCode).toBe(400)
        expect(sites.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: `${cause} ${repair}`, details: { reason: 'bing-sign-in-ended' } } })
        const doctor = await app!.inject({ method: 'GET', url: project + '/doctor?check=bing.auth.connection', headers })
        expect(doctor.json().checks).toMatchObject([{ status: 'fail', code: 'bing.auth.sign-in-ended', summary: cause, remediation: repair }])
      }

      await signIn()
      await job(siblingUrl + '/bing/inspect-sitemap', elsewhere)

      // A key takes the place of the sign-in, and no token stays behind.
      expect((await app!.inject({ method: 'POST', url: url + '/bing/connect', headers, payload: { useSavedKey: true } })).statusCode).toBe(200)
      expect(saved()).toMatchObject({ apiKey: 'fixture', siteUrl: 'https://example.test/' })
      expect(saved().oauth).toBeUndefined()
      expect(fs.readFileSync(operatorConfigPath, 'utf8')).toBe(OPERATOR_CONFIG)
    } finally {
      pacing.mockRestore()
      sitemap.mockRestore()
    }
  })

  it('sends dashboard telemetry without saving an install ID in the operator config.yaml', async () => {
    // Telemetry is on, the operator's file has no install ID yet, and a
    // runtime port override is set that must never reach the file.
    for (const key of ['CANONRY_TELEMETRY_DISABLED', 'DO_NOT_TRACK', 'CI', 'CANONRY_ANONYMOUS_ID']) vi.stubEnv(key, undefined)
    vi.stubEnv('CANONRY_PORT', '47700')
    const sent: Array<{ event?: unknown }> = []
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      if (typeof init?.body === 'string') sent.push(JSON.parse(init.body) as { event?: unknown })
      return new Response('{}')
    })
    const { authorization } = await startDashboard()

    const viewed = await app!.inject({
      method: 'POST', url: '/api/v1/telemetry/ui', headers: { authorization },
      payload: { event: 'ui.page_viewed', eventId: crypto.randomUUID(), uiSessionId: crypto.randomUUID(), page: '/' },
    })
    expect(viewed.json()).toEqual({ accepted: true })
    await vi.waitFor(() => expect(sent).toContainEqual(expect.objectContaining({ event: 'ui.page_viewed' })))
    expect(fs.readFileSync(operatorConfigPath, 'utf8')).toBe(OPERATOR_CONFIG)
  })

  it.each(['configPath', 'loadConfig'] as const)(
    'writes config changes back to the file its config came from (%s) and nowhere else',
    async (source) => {
      const serverConfigPath = path.join(root, 'server', 'config.yaml')
      const { authorization } = await startDashboard(
        source === 'configPath' ? { configPath: serverConfigPath } : { loadFrom: serverConfigPath },
      )
      await useDashboard(authorization)

      expect(fs.readFileSync(operatorConfigPath, 'utf8')).toBe(OPERATOR_CONFIG)
      const saved = parse(fs.readFileSync(serverConfigPath, 'utf8')) as CanonryConfig
      expect(saved).toMatchObject({
        apiUrl: 'http://127.0.0.1:47700',
        dashboard: { showResourceLinks: true },
        providers: { openai: { apiKey: 'sk-test-openai' } },
        google: { clientId: 'google-client-id', clientSecret: 'google-client-secret' },
      })
      expect(saved.dashboardPasswordHash).toMatch(/^scrypt\$/)
    },
  )
})
