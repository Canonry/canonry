// Executed by the synthetic smoke in a fresh process outside the checkout.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { drizzle } from 'drizzle-orm/better-sqlite3'

// A config consumer must be usable before the HTTP stack can be loaded.
const guard = registerHooks({
  resolve(specifier, context, next) {
    assert.notEqual(specifier, 'fastify', 'Config access eagerly loaded the server')
    return next(specifier, context)
  },
})
const { loadConfig, createServer } = await import('@canonry/canonry')
const config = { ...loadConfig(), database: process.argv[2] }
assert.equal(config.basePath, '/smoke/')
guard.deregister()

const db = drizzle(config.database)
try {
  const app = await createServer({ config, db, logger: false })
  try {
    const response = await app.inject({ method: 'GET', url: '/smoke/health' })
    assert.equal(response.statusCode, 200)
    assert.equal(response.json().basePath, '/smoke')
  } finally {
    await app.close()
  }
} finally {
  db.$client.close()
}
