/**
 * Refusals for a source that is not connected, or not set up far enough,
 * end with a step that works: the dashboard action, then the CLI command with
 * every required input and the project filled in. Each keeps its old code.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects } from '@canonry/canonry-db'
import { AppError } from '@canonry/canonry-contracts'
import { googleRoutes, type GoogleConnectionRecord } from '../src/google.js'
import { bingRoutes, type BingConnectionRecord } from '../src/bing.js'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

function baseApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'not-connected-refusals-'))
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
  return app
}

function googleApp(connection?: Partial<GoogleConnectionRecord>) {
  const app = baseApp()
  app.register(googleRoutes, {
    getGoogleAuthConfig: () => ({ clientId: 'client-id', clientSecret: 'client-secret' }),
    googleConnectionStore: {
      listConnections: () => [],
      getConnection: (_domain, type) => (connection && type === 'gsc'
        ? { domain: 'example.com', connectionType: 'gsc', accessToken: 'token', refreshToken: 'refresh', scopes: [], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...connection } as GoogleConnectionRecord
        : undefined),
      upsertConnection: (record) => record,
      updateConnection: () => undefined,
      deleteConnection: () => false,
    },
    googleStateSecret: 'test-secret-32-bytes-long-enough!',
  })
  return app
}

function bingApp(connection?: Partial<BingConnectionRecord>) {
  const app = baseApp()
  app.register(bingRoutes, {
    bingConnectionStore: {
      getConnection: () => (connection ? { domain: 'example.com', apiKey: 'bing-key', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...connection } as BingConnectionRecord : undefined),
      upsertConnection: (record) => record,
      updateConnection: () => undefined,
      deleteConnection: () => false,
    },
  })
  return app
}

describe('Search Console', () => {
  it('a sync with no connection names how to connect it, for this project', async () => {
    const app = googleApp()
    const response = await app.inject({ method: 'POST', url: '/projects/demo/google/gsc/sync', payload: {} })
    expect(response.statusCode).toBe(400)
    expect(response.json().error).toEqual({
      code: 'INTEGRATION_NOT_CONNECTED',
      message: 'No GSC connection found for this domain. Connect Google Search Console from the project. From the CLI: `canonry google connect demo`.',
      details: { reason: 'integration-not-connected', integration: 'gsc', remediation: 'Connect Google Search Console from the project. From the CLI: `canonry google connect demo`.' },
    })
    await app.close()
  })

  it.each([
    ['GET', '/projects/demo/google/gsc/sitemaps', undefined],
    ['POST', '/projects/demo/google/gsc/inspect', { url: 'https://example.com/page' }],
    ['POST', '/projects/demo/google/gsc/discover-sitemaps', {}],
    ['POST', '/projects/demo/google/gsc/inspect-sitemap', {}],
  ] as const)('a connection with no property names how to pick one, with both arguments (%s %s)', async (method, url, payload) => {
    // A token good for an hour, so nothing is refreshed before the property is read.
    const app = googleApp({ propertyId: null, tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString() })
    const response = await app.inject({ method, url, ...(payload ? { payload } : {}) })
    expect(response.statusCode).toBe(400)
    const remediation = "Pick one in the project's Search Console section and choose Save property. From the CLI: `canonry google properties demo` lists them, then `canonry google set-property demo <url>`."
    expect(response.json().error).toEqual({
      code: 'VALIDATION_ERROR',
      message: `No GSC property configured for this connection. ${remediation}`,
      details: { reason: 'gsc-property-not-set', remediation },
    })
    await app.close()
  })
})

describe('Bing', () => {
  it('a missing connection keeps <project>, since the lookup is by domain, and names the API key', async () => {
    const app = bingApp()
    const response = await app.inject({ method: 'POST', url: '/projects/demo/bing/sitemaps', payload: { sitemapUrl: 'https://example.com/sitemap.xml' } })
    expect(response.statusCode).toBe(400)
    expect(response.json().error).toEqual({
      code: 'INTEGRATION_NOT_CONNECTED',
      message: 'No Bing connection found for this domain. Connect Bing Webmaster Tools from the project. From the CLI: `canonry bing connect <project> --sign-in`, or with `--api-key <key>`.',
      details: { reason: 'integration-not-connected', integration: 'bing', remediation: 'Connect Bing Webmaster Tools from the project. From the CLI: `canonry bing connect <project> --sign-in`, or with `--api-key <key>`.' },
    })
    await app.close()
  })

  it('a connection with no site names the dashboard button and how to list the sites', async () => {
    const app = bingApp({ siteUrl: null })
    const response = await app.inject({ method: 'POST', url: '/projects/demo/bing/sitemaps', payload: { sitemapUrl: 'https://example.com/sitemap.xml' } })
    expect(response.statusCode).toBe(400)
    const remediation = "Pick the site in the project's Bing section and choose Set Site. From the CLI: `canonry bing sites <project>` lists them, then `canonry bing set-site <project> <url>`."
    expect(response.json().error).toEqual({
      code: 'VALIDATION_ERROR',
      message: `No Bing site configured. ${remediation}`,
      details: { reason: 'bing-site-not-set', remediation },
    })
    await app.close()
  })
})
