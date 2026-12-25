/**
 * An instance with no Google OAuth client refuses Google routes with the
 * cause and the setup commands, not only "not configured": an agent hits this
 * during setup, and the CLI's text output prints nothing but the message.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects } from '@canonry/canonry-db'
import { AppError } from '@canonry/canonry-contracts'
import { googleRoutes } from '../src/google.js'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

function buildApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-oauth-missing-'))
  dirs.push(tmpDir)
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const now = new Date().toISOString()
  db.insert(projects).values({ id: 'p-demo', name: 'demo', displayName: 'Demo', canonicalDomain: 'example.com', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  const app = Fastify()
  app.decorate('db', db)
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) return reply.status(error.statusCode).send(error.toJSON())
    throw error
  })
  app.register(googleRoutes, {
    // No OAuth client on this instance.
    getGoogleAuthConfig: () => ({}),
    googleConnectionStore: {
      listConnections: () => [],
      getConnection: () => undefined,
      upsertConnection: (connection) => connection,
      updateConnection: () => undefined,
      deleteConnection: () => false,
    },
    googleStateSecret: 'test-secret-32-bytes-long-enough!',
  })
  return app
}

describe('Google routes without an OAuth client', () => {
  it('names the setup commands for Search Console and Analytics', async () => {
    const app = buildApp()
    const response = await app.inject({ method: 'GET', url: '/projects/demo/google/properties' })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({ error: {
      code: 'VALIDATION_ERROR',
      message: 'Google OAuth is not configured on this instance. Set the Google OAuth client in Settings, then connect Search Console from the project. From the CLI: `canonry settings google --client-id <id> --client-secret <secret> --target server`, then `canonry google connect <project>`.',
      details: { reason: 'google-oauth-not-configured', remediation: 'Set the Google OAuth client in Settings, then connect Search Console from the project. From the CLI: `canonry settings google --client-id <id> --client-secret <secret> --target server`, then `canonry google connect <project>`.' },
    } })
    await app.close()
  })

  it('points a GA4 connect at --type ga4, not at Search Console', async () => {
    const app = buildApp()
    const response = await app.inject({ method: 'POST', url: '/projects/demo/google/connect', payload: { type: 'ga4' } })
    expect(response.statusCode).toBe(400)
    expect(response.json().error.message).toBe('Google OAuth is not configured on this instance. Set the Google OAuth client in Settings, then connect Google Analytics from the project. From the CLI: `canonry settings google --client-id <id> --client-secret <secret> --target server`, then `canonry google connect <project> --type ga4`.')
    const gsc = await app.inject({ method: 'POST', url: '/projects/demo/google/connect', payload: { type: 'gsc' } })
    expect(gsc.json().error.message).toMatch(/then `canonry google connect <project>`\.$/)
    await app.close()
  })

  it('points Business Profile at its own connect command', async () => {
    const app = buildApp()
    const businessProfile = 'Google OAuth is not configured on this instance. Set the Google OAuth client in Settings, then connect Business Profile from the project. From the CLI: `canonry settings google --client-id <id> --client-secret <secret> --target server`, then `canonry gbp connect <project>`.'
    const response = await app.inject({ method: 'GET', url: '/projects/demo/gbp/accounts' })
    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: businessProfile,
      details: { reason: 'google-oauth-not-configured' },
    })
    // `canonry gbp connect` starts here, on the shared Google connect route.
    const connect = await app.inject({ method: 'POST', url: '/projects/demo/google/connect', payload: { type: 'gbp' } })
    expect(connect.statusCode).toBe(400)
    expect(connect.json().error.message).toBe(businessProfile)
    const discover = await app.inject({ method: 'POST', url: '/projects/demo/gbp/locations/discover', payload: {} })
    expect(discover.json().error.message).toBe(businessProfile)
    await app.close()
  })

  it('sets the client on the server the CLI talks to, so a remote server is not missed', async () => {
    const app = buildApp()
    const response = await app.inject({ method: 'GET', url: '/projects/demo/google/properties' })
    // The command's default writes only the local config file.
    expect(response.json().error.details.remediation).toContain('--target server`')
    await app.close()
  })
})
