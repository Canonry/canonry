// The timer checks keep password work off the event loop. The exact
// per-source thresholds and caller isolation live in session-auth-panel2.
import crypto from 'node:crypto'
import Fastify from 'fastify'
import { expect, onTestFinished, test } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import { hashUserPassword, verifyUserPassword } from '../src/user-password.js'

const ROOT_KEY = 'cnry_login_cost_root'
const ADMIN_PASSWORD = 'a-long-enough-admin-password'

async function buildApp() {
  const db = createTestDatabase()
  const app = Fastify()
  onTestFinished(async () => {
    try {
      await app.close()
    } finally {
      db.$client.close()
    }
  })

  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name: 'root',
    keyHash: hashApiKey(ROOT_KEY),
    keyPrefix: ROOT_KEY.slice(0, 9),
    scopes: ['*'],
    createdAt: new Date().toISOString(),
  }).run()

  app.register(apiRoutes, { db })
  await app.ready()

  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/users',
    headers: { authorization: `Bearer ${ROOT_KEY}` },
    payload: { name: 'owner', password: ADMIN_PASSWORD, role: 'admin' },
  })
  expect(created.statusCode).toBe(201)
  return { app }
}

test('verifying a password does not hold the event loop', async () => {
  const digest = await hashUserPassword(ADMIN_PASSWORD)

  // A timer queued immediately before the derivation. If the derivation runs
  // on the loop, this callback cannot possibly fire until it is finished.
  let timerFired = false
  setTimeout(() => { timerFired = true }, 0)

  await verifyUserPassword('a-wrong-guess', digest)

  expect(timerFired).toBe(true)
})

test('hashing a password does not hold the event loop either', async () => {
  let timerFired = false
  setTimeout(() => { timerFired = true }, 0)

  await hashUserPassword(ADMIN_PASSWORD)

  expect(timerFired).toBe(true)
})

test('the server still answers an unrelated request during a burst of sign-ins', async () => {
  const { app } = await buildApp()
  // This checks concurrent route responses. The timers above catch a
  // synchronous derivation independently of machine speed.
  const burst = Promise.all(Array.from({ length: 24 }, (_, index) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress: `198.51.100.${index}`,
      payload: { name: `nobody-${index}`, password: 'whatever-they-guessed' },
    })))

  const health = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' })
  expect(health.statusCode).toBe(200)

  // And the burst itself still resolves — every attempt gets an answer rather
  // than hanging behind the budget.
  const statuses = (await burst).map(response => response.statusCode)
  expect(statuses).toHaveLength(24)
  expect(statuses.every(status => status === 401 || status === 429)).toBe(true)
}, 30_000)

test('valid credentials sign in without an origin header', async () => {
  const { app } = await buildApp()
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress: '192.0.2.55',
    payload: { name: 'owner', password: ADMIN_PASSWORD },
  })
  expect(res.statusCode).toBe(200)
  expect(String(res.headers['set-cookie'])).toContain('HttpOnly')
  expect(String(res.headers['set-cookie'])).toContain('SameSite=Lax')
})
