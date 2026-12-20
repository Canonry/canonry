/**
 * Second panel. Every one of these is a defence that was ONE step from off:
 * a budget an attacker could opt out of with a header, a gate that read
 * "administrators only" but asked the wrong question of a key, and a lockout
 * pointed at the victim instead of the attacker.
 */
import crypto from 'node:crypto'
import Fastify from 'fastify'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, projects, type DatabaseClient } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import { USER_SESSION_COOKIE_NAME } from '../src/user-session.js'

// Keep real password checks through the full admission window, including
// the unknown-account digest. Only the expensive histories need extra time.
vi.setConfig({ testTimeout: 30_000 })

const ROOT_KEY = 'cnry_panel2_root'
const ADS_KEY = 'cnry_panel2_ads'
const EMPTY_SCOPE_KEY = 'cnry_panel2_empty'
const ADMIN_PASSWORD = 'a-long-enough-admin-password'
const ORIGIN = 'http://localhost:4100'
const HOST = 'localhost:4100'

let db: DatabaseClient
let app: ReturnType<typeof Fastify>

function seedKey(name: string, token: string, scopes: string[]) {
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name,
    keyHash: hashApiKey(token),
    keyPrefix: token.slice(0, 9),
    scopes,
    createdAt: new Date().toISOString(),
  }).run()
}

function withKey(token: string) {
  return { authorization: `Bearer ${token}` }
}

async function createAccount(name: string, password: string, role: 'admin' | 'viewer') {
  return app.inject({
    method: 'POST',
    url: '/api/v1/users',
    headers: withKey(ROOT_KEY),
    payload: { name, password, role },
  })
}

/** One sign-in attempt, from a stated address, optionally claiming a forwarded one. */
function attempt(opts: {
  name: string
  password: string
  from: string
  forwardedFor?: string
}) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress: opts.from,
    headers: {
      origin: ORIGIN,
      host: HOST,
      ...(opts.forwardedFor ? { 'x-forwarded-for': opts.forwardedFor } : {}),
    },
    payload: { name: opts.name, password: opts.password },
  })
}

beforeEach(async () => {
  db = createTestDatabase()

  const now = new Date().toISOString()
  db.insert(projects).values({
    id: crypto.randomUUID(),
    name: 'sample',
    displayName: 'Sample',
    canonicalDomain: 'sample.example',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()

  seedKey('root', ROOT_KEY, ['*'])
  // Neither of these is read-only and neither is project-scoped, so a gate that
  // only asks those two questions lets them both through.
  seedKey('ads-writer', ADS_KEY, ['ads.write'])
  seedKey('no-scopes', EMPTY_SCOPE_KEY, [])

  app = Fastify()
  app.register(apiRoutes, { db })
  await app.ready()
  expect((await createAccount('owner', ADMIN_PASSWORD, 'admin')).statusCode).toBe(201)
})

afterEach(async () => {
  await app.close()
  db.$client.close()
})

test('one direct caller spends one budget across missing, malformed and changing forwarded headers', async () => {
  // Every name differs so only the per-caller limit can be reached.
  // Same socket behind an undeclared proxy, including a bystander's valid forwarded IP.
  const from = '10.0.0.2'
  for (let i = 0; i < 30; i++) {
    const res = await attempt({
      name: `nobody-${i}`, password: 'a-wrong-guess', from,
      ...(i % 2 === 0 ? { forwardedFor: i % 4 === 0 ? 'totally-made-up' : `10.0.0.${i}` } : {}),
    })
    expect([res.statusCode, res.json().error.code], `attempt ${i + 1}`).toEqual([401, 'AUTH_REQUIRED'])
  }
  const valid = { name: 'owner', password: ADMIN_PASSWORD }
  for (const headers of [{}, { forwardedFor: 'totally-made-up' }, { forwardedFor: '10.0.0.240' }, { forwardedFor: '198.51.100.4' }]) {
    const limited = await attempt({ ...valid, from, ...headers })
    expect([limited.statusCode, limited.json().error.code]).toEqual([429, 'QUOTA_EXCEEDED'])
  }
  const other = await attempt({ ...valid, from: '198.51.100.4' })
  expect(other.statusCode).toBe(200)
  expect(other.json().user).toEqual({ name: 'owner', role: 'admin' })
})

test('listing accounts requires account access even for unscoped or unrelated write keys', async () => {
  const list = (token: string) => app.inject({ method: 'GET', url: '/api/v1/users', headers: withKey(token) })
  for (const token of [ADS_KEY, EMPTY_SCOPE_KEY]) {
    const denied = await list(token)
    expect([denied.statusCode, denied.json().error.code]).toEqual([403, 'FORBIDDEN'])
  }
  const allowed = await list(ROOT_KEY)
  expect(allowed.statusCode).toBe(200)
  expect(allowed.json().users).toMatchObject([{ name: 'owner' }])
})

test('each source exhausts its own account allowance without locking out the owner', async () => {
  const name = 'owner'
  for (const from of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) {
    for (let i = 0; i < 10; i++) {
      const res = await attempt({ name, password: 'a-wrong-guess', from })
      expect([res.statusCode, res.json().error.code], `${from} attempt ${i + 1}`).toEqual([401, 'AUTH_REQUIRED'])
    }
    // A correct password cannot release the source early. It must work
    // elsewhere, even when the same account is targeted from many sources.
    for (const password of ['a-wrong-guess', 'another-wrong-guess', ADMIN_PASSWORD]) {
      const blocked = await attempt({ name, password, from })
      expect([blocked.statusCode, blocked.json().error.code], from).toEqual([429, 'QUOTA_EXCEEDED'])
    }
    const realAdmin = await attempt({ name, password: ADMIN_PASSWORD, from: '198.51.100.4' })
    expect(realAdmin.statusCode, from).toBe(200)
    expect(realAdmin.json().user).toEqual({ name, role: 'admin' })
  }
  // Successful sign-ins elsewhere did not clear the first source's block.
  const stillBlocked = await attempt({ name, password: ADMIN_PASSWORD, from: '203.0.113.1' })
  expect([stillBlocked.statusCode, stillBlocked.json().error.code]).toEqual([429, 'QUOTA_EXCEEDED'])
})

async function signInCookie(name: string, password: string) {
  const signedIn = await attempt({ name, password, from: '198.51.100.4' })
  expect(signedIn.statusCode).toBe(200)
  const session = signedIn.cookies.find(({ name }: { name: string }) => name === USER_SESSION_COOKIE_NAME)
  expect(session?.value).toBeTruthy()
  return `${USER_SESSION_COOKIE_NAME}=${session!.value}`
}

test('another origin cannot sign somebody out', async () => {
  const cookie = await signInCookie('owner', ADMIN_PASSWORD)
  const logout = (origin: string) => app.inject({
    method: 'POST', url: '/api/v1/auth/logout', headers: { cookie, origin, host: HOST },
  })
  const forced = await logout('http://evil.localhost:4100')
  expect([forced.statusCode, forced.json().error.code]).toEqual([403, 'FORBIDDEN'])
  const stillSignedIn = await app.inject({ method: 'GET', url: '/api/v1/projects', headers: { cookie } })
  expect(stillSignedIn.statusCode).toBe(200)
  expect((await logout(ORIGIN)).statusCode).toBe(204)
})

test('a viewer can ask for a plan preview only from the dashboard origin', async () => {
  const password = 'a-long-enough-viewer-password'
  expect((await createAccount('watcher', password, 'viewer')).statusCode).toBe(201)
  const cookie = await signInCookie('watcher', password)
  const preview = (origin: string) => app.inject({
    method: 'POST',
    url: '/api/v1/projects/sample/measurement-plan/compile-preview',
    headers: { cookie, origin, host: HOST },
    payload: { schemaVersion: 1, targets: [], groups: [], targetQuerySelections: [] },
  })
  const denied = await preview('http://evil.localhost:4100')
  expect([denied.statusCode, denied.json().error.code]).toEqual([403, 'FORBIDDEN'])
  expect((await preview(ORIGIN)).statusCode).toBe(200)
})
