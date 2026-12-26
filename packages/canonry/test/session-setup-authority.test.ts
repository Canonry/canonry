import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import { dashboardSessions } from '@canonry/canonry-db'
import { clearDashboardPassword, type CanonryConfig } from '../src/config.js'

import {
  LAN,
  LOCAL_LOOKING,
  PASSWORD,
  DEFAULT_KEY_ID,
  ROOT_KEY_REQUIRED,
  SERVER_KEY_MISSING,
  app,
  db,
  tmpDir,
  buildServer,
  restartFromDisk,
  setup,
  mintKey,
  loseRootKey,
  notTheConfiguredKey,
  createProject,
  expectRefusedWithoutWrites,
  sessionKey,
  setupAuditEntries,
  useFirstRunInstall,
  type SetupRequestCase,
} from './session-setup-fixture.js'

// The first dashboard password is a standing credential for the install's
// default `*` key: every password sign-in binds to that key. Setting it is
// therefore root, and only the root key itself, or a request made directly on
// this machine, may do it.

describe('first-run POST /session/setup authority', () => {
  useFirstRunInstall()

  describe('on an off-box bind', () => {
    it('keeps first-run setup untouched until the exact root key is presented as a Bearer token', async () => {
      const { config, rootKey } = await buildServer('0.0.0.0')
      const projectId = await createProject(rootKey)
      // The two independent dimensions are project restriction and scopes.
      // Even a second unrestricted instance key cannot set the root password.
      for (const project of [{}, { projectId }]) {
        for (const scope of [{}, { scopes: ['read'] }]) {
          const key = await mintKey(rootKey, { name: crypto.randomUUID(), ...project, ...scope })
          expect(key.id).not.toBe(DEFAULT_KEY_ID)
          expectRefusedWithoutWrites(await setup({ ...LAN, authorization: `Bearer ${key.key}` }), config, ROOT_KEY_REQUIRED)
        }
      }
      for (const authorization of [
        undefined, `Bearer cnry_${crypto.randomBytes(16).toString('hex')}`, 'Bearer', 'Bearer ',
        rootKey, `Basic ${rootKey}`, `bearer ${rootKey}`, `Bearer  ${rootKey}`, `Bearer ${rootKey} ${rootKey}`,
      ]) {
        const refused = await setup(authorization === undefined ? LAN : { ...LAN, authorization })
        expectRefusedWithoutWrites(refused, config, ROOT_KEY_REQUIRED)
      }

      const local = { host: '127.0.0.1:4100' }
      expectRefusedWithoutWrites(await setup(local), config, ROOT_KEY_REQUIRED)
      const root = { ...local, authorization: `Bearer ${rootKey}` }

      const accepted = await setup({ ...root, 'user-agent': 'setup-client/1.0' })
      expect(accepted.statusCode).toBe(200)
      expect(accepted.json()).toEqual({ authenticated: true })
      expect(await sessionKey(accepted, local)).toMatchObject({ id: DEFAULT_KEY_ID, scopes: ['*'], projectId: null })
      const onDisk = parse(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as CanonryConfig
      expect(onDisk.dashboardPasswordHash).toMatch(/^scrypt\$1\$/)
      expect(config.dashboardPasswordHash).toBe(onDisk.dashboardPasswordHash)
      expect(await setupAuditEntries(rootKey)).toEqual([expect.objectContaining({
        projectId: null,
        actor: `api-key:${DEFAULT_KEY_ID}`,
        credentialId: DEFAULT_KEY_ID,
        userAgent: 'setup-client/1.0',
        entityType: 'dashboard-password',
        entityId: null,
        diff: { authorizedBy: 'root-api-key' },
      })])

      // Setup is one-time; the auth gate still answers first for a keyless caller.
      const again = await setup(root)
      expect(again.statusCode).toBe(400)
      expect(again.json().error.message).toBe('Dashboard password is already configured')
      expect((await setup(LAN)).statusCode).toBe(401)

      // The password now signs in to the same default key.
      const signIn = await app!.inject({ method: 'POST', url: '/api/v1/session', headers: LAN, payload: { password: PASSWORD } })
      expect(signIn.statusCode).toBe(200)
      expect(await sessionKey(signIn, LAN)).toMatchObject({ id: DEFAULT_KEY_ID })
    })

    // Only the bind refuses these: each request is direct and local in every
    // way the request checks can see. A same-host proxy or a `--network host`
    // container sends a remote visitor's request exactly like this.
    it.each<SetupRequestCase & { bind: string }>([
      { name: 'localhost', bind: '0.0.0.0', headers: LOCAL_LOOKING },
      { name: 'IPv6 loopback', bind: '::', headers: { host: '[::1]:4100' }, remoteAddress: '::1' },
    ])('requires the root key for a direct request to $name on a $bind bind', async ({ bind, headers, remoteAddress }) => {
      const { config, rootKey } = await buildServer(bind)

      expectRefusedWithoutWrites(await setup(headers, remoteAddress), config, ROOT_KEY_REQUIRED)

      const accepted = await setup({ ...headers, authorization: `Bearer ${rootKey}` }, remoteAddress)
      expect(accepted.statusCode).toBe(200)
      expect(await sessionKey(accepted, headers)).toMatchObject({ id: DEFAULT_KEY_ID })
    })

    // No key can pass while the root key has no live row. The caller who
    // presents the key still in config.yaml is told to rerun bootstrap rather
    // than that the key is wrong; any other caller learns nothing about the
    // key's state.
    it.each(['revoked', 'deleted'] as const)('refuses every key when the root key is %s, writing nothing, and tells only its holder to rerun bootstrap', async (state) => {
      const { config, rootKey } = await buildServer('0.0.0.0')
      const other = await loseRootKey(state, rootKey)

      expectRefusedWithoutWrites(await setup({ ...LAN, authorization: `Bearer ${rootKey}` }), config, SERVER_KEY_MISSING)
      for (const authorization of notTheConfiguredKey(other.key)) {
        const refused = await setup({ ...LAN, ...(authorization === undefined ? {} : { authorization }) })
        expectRefusedWithoutWrites(refused, config, ROOT_KEY_REQUIRED)
      }
    })

    // The gate answers before the one-time check, so this holds long after
    // setup too, for example once an operator revokes the root key.
    it.each(['revoked', 'deleted'] as const)('tells only the root key holder to rerun bootstrap after setup when the root key is %s', async (state) => {
      const { config, rootKey } = await buildServer('0.0.0.0')
      expect((await setup({ ...LAN, authorization: `Bearer ${rootKey}` })).statusCode).toBe(200)
      const passwordHash = config.dashboardPasswordHash
      const configured = fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')
      const other = await loseRootKey(state, rootKey)

      for (const authorization of notTheConfiguredKey(other.key)) {
        const refused = await setup({ ...LAN, ...(authorization === undefined ? {} : { authorization }) })
        expect(refused.statusCode).toBe(401)
        expect(refused.json()).toEqual({ error: ROOT_KEY_REQUIRED })
        expect(refused.cookies).toEqual([])
      }
      const holder = await setup({ ...LAN, authorization: `Bearer ${rootKey}` })
      expect(holder.statusCode).toBe(401)
      expect(holder.json()).toEqual({ error: SERVER_KEY_MISSING })
      expect(holder.cookies).toEqual([])
      expect(config.dashboardPasswordHash).toBe(passwordHash)
      expect(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')).toBe(configured)
    })

    // The audit row, the session, and config.yaml are written together: a
    // failure in any of them leaves no password behind, so a retry can finish.
    it('writes nothing when the audit row cannot be written, and a retry succeeds', async () => {
      const { config, rootKey } = await buildServer('0.0.0.0')
      const root = { ...LAN, authorization: `Bearer ${rootKey}` }
      db!.$client.exec(`CREATE TEMP TRIGGER refuse_audit BEFORE INSERT ON main.audit_log
        BEGIN SELECT RAISE(ABORT, 'audit log unavailable'); END`)

      const failed = await setup(root)
      expect(failed.statusCode).toBe(500)
      expect(failed.cookies).toEqual([])
      expect(config.dashboardPasswordHash).toBeUndefined()
      expect(fs.existsSync(path.join(tmpDir, 'config.yaml'))).toBe(false)
      expect(db!.select().from(dashboardSessions).all()).toEqual([])

      db!.$client.exec('DROP TRIGGER temp.refuse_audit')
      const retried = await setup(root)
      expect(retried.statusCode).toBe(200)
      expect(await sessionKey(retried, LAN)).toMatchObject({ id: DEFAULT_KEY_ID })
      expect(await setupAuditEntries(rootKey)).toHaveLength(1)
    })

    it('writes nothing when config.yaml cannot be saved, and a retry succeeds', async () => {
      const configDir = path.join(tmpDir, 'config')
      const { config, rootKey } = await buildServer('0.0.0.0', {}, path.join(configDir, 'config.yaml'))
      const root = { ...LAN, authorization: `Bearer ${rootKey}` }
      // A regular file where the config directory goes: nothing can be saved in it.
      fs.writeFileSync(configDir, '')

      const failed = await setup(root)
      expect(failed.statusCode).toBe(500)
      expect(failed.cookies).toEqual([])
      expect(config.dashboardPasswordHash).toBeUndefined()
      expect(db!.select().from(dashboardSessions).all()).toEqual([])

      fs.rmSync(configDir)
      expect(await setupAuditEntries(rootKey)).toEqual([])
      const retried = await setup(root)
      expect(retried.statusCode).toBe(200)
      expect(await sessionKey(retried, LAN)).toMatchObject({ id: DEFAULT_KEY_ID })
      expect(await setupAuditEntries(rootKey)).toHaveLength(1)
      expect(fs.existsSync(path.join(configDir, 'config.yaml'))).toBe(true)
    })
  })

  // `canonry dashboard reset-password` edits config.yaml without a request, so
  // the first start that finds the password gone records it, once.
  describe('after the password is cleared from config.yaml', () => {
    async function passwordAuditTrail(rootKey: string) {
      const history = await app!.inject({
        method: 'GET', url: '/api/v1/history', headers: { ...LAN, authorization: `Bearer ${rootKey}` },
      })
      expect(history.statusCode).toBe(200)
      return (history.json() as Array<{ entityType: string; action: string; actor: string; diff: unknown; createdAt: string }>)
        .filter(entry => entry.entityType === 'dashboard-password')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(({ action, actor, diff }) => ({ action, actor, diff }))
    }

    it('reopens setup and adds one cleared row to the audit trail', async () => {
      const { rootKey } = await buildServer('0.0.0.0')
      const root = { ...LAN, authorization: `Bearer ${rootKey}` }
      expect((await setup(root)).statusCode).toBe(200)
      const created = {
        action: 'dashboard-password.created', actor: `api-key:${DEFAULT_KEY_ID}`, diff: { authorizedBy: 'root-api-key' },
      }

      // A restart with the password still on disk records nothing.
      await restartFromDisk()
      expect(await passwordAuditTrail(rootKey)).toEqual([created])

      expect(clearDashboardPassword().cleared).toBe(true)
      await restartFromDisk()
      await restartFromDisk()
      const cleared = { action: 'dashboard-password.cleared', actor: 'system', diff: { detectedAt: 'startup' } }
      expect(await passwordAuditTrail(rootKey)).toEqual([created, cleared])

      const status = await app!.inject({ method: 'GET', url: '/api/v1/session', headers: LAN })
      expect(status.json()).toEqual({ authenticated: false, setupRequired: true })
      expect((await setup(root)).statusCode).toBe(200)
      expect(await passwordAuditTrail(rootKey)).toEqual([created, cleared, created])
    })
  })
})
