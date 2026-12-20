import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, oauthClients, projects, users } from '@canonry/canonry-db'
import { apiRoutes, hashApiKey, hashUserPassword, registerOAuthAdminRoutes } from '../src/index.js'

/**
 * OAuth clients belong to the whole install: the list names every connector
 * and the addresses it sends sign-in codes to, and revoking one cuts off
 * everyone who uses it. Both are for an administrator of the install, which is
 * an admin account or the install's own wildcard key. A key bound to one
 * project, or narrower than the install, is refused.
 */

const ORIGIN = 'http://localhost:4100'
const HOST = 'localhost:4100'
const ADMIN_PASSWORD = 'a-long-enough-admin-password'
const VIEWER_PASSWORD = 'a-long-enough-viewer-password'

const NARROW_KEY_REFUSAL = {
  code: 'FORBIDDEN',
  message: 'This API key is narrower than the install, so it cannot use an administrator surface.',
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-oauth-admin-'))
  const db = createTestDatabase(path.join(dir, 'test.db'))
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: 'p-demo', name: 'demo', displayName: 'demo', canonicalDomain: 'demo.example', country: 'US', language: 'en', createdAt: now, updatedAt: now,
  }).run()
  db.insert(users).values([
    { id: 'admin-user', name: 'admin', nameKey: 'admin', passwordHash: await hashUserPassword(ADMIN_PASSWORD), role: 'admin', createdAt: now },
    { id: 'viewer-user', name: 'viewer', nameKey: 'viewer', passwordHash: await hashUserPassword(VIEWER_PASSWORD), role: 'viewer', createdAt: now },
  ]).run()
  db.insert(oauthClients).values({
    id: 'connector', name: 'Connector', redirectUris: ['https://connector.example/callback'], registration: 'operator', createdAt: now,
  }).run()

  const app = Fastify()
  app.register(apiRoutes, {
    db,
    skipAuth: false,
    // As the local server mounts them: inside the authenticated API scope.
    registerAuthenticatedRoutes: scope => registerOAuthAdminRoutes(scope, { db }),
  })
  await app.ready()
  cleanups.push(async () => {
    await app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  let keys = 0
  const key = (scopes: string[], projectId: string | null = null) => {
    keys += 1
    const token = `cnry_oauth_admin_${keys}`
    db.insert(apiKeys).values({
      id: `key-${keys}`, name: `key-${keys}`, keyHash: hashApiKey(token), keyPrefix: token.slice(0, 9), scopes, projectId, createdAt: now,
    }).run()
    return { authorization: `Bearer ${token}` }
  }
  const session = async (name: string, password: string) => {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin: ORIGIN, host: HOST }, payload: { name, password } })
    expect(response.statusCode).toBe(200)
    const cookie = String([response.headers['set-cookie']].flat()[0]).split(';')[0]!
    return { cookie, origin: ORIGIN, host: HOST }
  }
  const list = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/api/v1/oauth/clients', headers })
  const revoke = (headers: Record<string, string>) => app.inject({ method: 'DELETE', url: '/api/v1/oauth/clients/connector', headers })
  const revokedAt = () => db.select().from(oauthClients).where(eq(oauthClients.id, 'connector')).get()?.revokedAt ?? null
  return { key, session, list, revoke, revokedAt }
}

describe('OAuth client administration', () => {
  it('lets an admin account and the install wildcard key list and revoke clients', async () => {
    const h = await harness()
    const admin = await h.session('admin', ADMIN_PASSWORD)
    const listed = await h.list(admin)
    expect(listed.statusCode).toBe(200)
    expect(listed.json<{ clients: { id: string }[] }>().clients.map(client => client.id)).toEqual(['connector'])
    expect((await h.list(h.key(['*']))).statusCode).toBe(200)

    const revoked = await h.revoke(h.key(['*']))
    expect(revoked.statusCode).toBe(200)
    expect(h.revokedAt()).not.toBeNull()
  })

  it('refuses a key bound to one project, whatever its scopes, and leaves the client live', async () => {
    const h = await harness()
    for (const scopes of [['*'], ['seo.write']]) {
      const bound = h.key(scopes, 'p-demo')
      for (const [action, answer] of [['list', await h.list(bound)], ['revoke', await h.revoke(bound)]] as const) {
        expect(answer.statusCode, `${action} with a project-bound ${scopes.join(',')} key`).toBe(403)
        expect(answer.json<{ error: unknown }>().error).toMatchObject(NARROW_KEY_REFUSAL)
      }
    }
    expect(h.revokedAt()).toBeNull()
  })

  it('refuses a key narrower than the install, and leaves the client live', async () => {
    const h = await harness()
    for (const scopes of [['read'], ['users.read'], ['write'], ['keys.write']]) {
      const listed = await h.list(h.key(scopes))
      expect(listed.statusCode, `list with ${scopes.join(',')}`).toBe(403)
      expect(listed.json<{ error: unknown }>().error).toMatchObject(NARROW_KEY_REFUSAL)
    }
    for (const scopes of [['write'], ['keys.write'], ['users.write']]) {
      const revoked = await h.revoke(h.key(scopes))
      expect(revoked.statusCode, `revoke with ${scopes.join(',')}`).toBe(403)
      expect(revoked.json<{ error: unknown }>().error).toMatchObject(NARROW_KEY_REFUSAL)
    }
    expect(h.revokedAt()).toBeNull()
  })

  it('tells a viewer account the client list is for administrators, and leaves the client live', async () => {
    const h = await harness()
    const viewer = await h.session('viewer', VIEWER_PASSWORD)
    const listed = await h.list(viewer)
    expect(listed.statusCode).toBe(403)
    expect(listed.json<{ error: unknown }>().error).toMatchObject({ code: 'FORBIDDEN', message: 'Only an administrator account can use this.' })
    expect((await h.revoke(viewer)).statusCode).toBe(403)
    expect(h.revokedAt()).toBeNull()
  })
})
