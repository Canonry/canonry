import { afterEach, test, expect, vi } from 'vitest'

import type { CanonryConfig } from '../src/config.js'
import {
  connectionGoogleClient,
  getGoogleConnection,
  listGoogleConnections,
  patchGoogleConnection,
  removeGoogleConnection,
  setGoogleAuthConfig,
  upsertGoogleConnection,
} from '../src/google-config.js'

afterEach(() => vi.unstubAllEnvs())

function makeConfig(): CanonryConfig {
  return {
    apiUrl: 'http://localhost:4100',
    database: '/tmp/canonry.db',
    apiKey: 'cnry_test',
  }
}

test('google config helpers store auth credentials and domain-scoped connections in local config', () => {
  const config = makeConfig()
  setGoogleAuthConfig(config, {
    clientId: 'google-client-id',
    clientSecret: 'google-client-secret',
  })

  const createdAt = new Date().toISOString()
  upsertGoogleConnection(config, {
    domain: 'example.com',
    connectionType: 'gsc',
    propertyId: 'sc-domain:example.com',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    scopes: ['scope-1'],
    createdAt,
    updatedAt: createdAt,
  })

  const conn = getGoogleConnection(config, 'example.com', 'gsc')
  expect(conn).toBeTruthy()
  expect(conn.propertyId).toBe('sc-domain:example.com')
  expect(conn.refreshToken).toBe('refresh-token')
  expect(listGoogleConnections(config, 'example.com').map((entry) => entry.connectionType)).toEqual(['gsc'])

  const updated = patchGoogleConnection(config, 'example.com', 'gsc', {
    accessToken: 'new-access-token',
    updatedAt: new Date().toISOString(),
  })
  expect(updated).toBeTruthy()
  expect(updated.accessToken).toBe('new-access-token')

  expect(removeGoogleConnection(config, 'example.com', 'gsc')).toBe(true)
  expect(getGoogleConnection(config, 'example.com', 'gsc')).toBe(undefined)
})

test('a sync refreshes through the Google app that made the connection', () => {
  const own = { clientId: 'own-client', clientSecret: 'own-secret' }
  const config = makeConfig()
  setGoogleAuthConfig(config, own)
  const connection = { domain: 'example.com', connectionType: 'gsc' as const, createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z' }
  // Connections made before the built-in sign-in existed used the saved app.
  expect(connectionGoogleClient(config, connection)).toEqual(own)
  const builtIn = { ...connection, googleApp: 'canonry' as const }
  expect(connectionGoogleClient(config, builtIn)).toEqual({ signInService: 'https://connect.canonry.ai' })
  // Turned off, it cannot borrow the saved app: Google would refuse its tokens.
  vi.stubEnv('CANONRY_GOOGLE_SIGN_IN_SERVICE', 'off')
  expect(connectionGoogleClient(config, builtIn)).toBeNull()
  vi.stubEnv('CANONRY_GOOGLE_SIGN_IN_SERVICE', 'http://localhost:4102/')
  expect(connectionGoogleClient(config, builtIn)).toEqual({ signInService: 'http://localhost:4102' })
  // Google tokens go to this address, so a mistake must stop the server.
  vi.stubEnv('CANONRY_GOOGLE_SIGN_IN_SERVICE', 'https://mcp.canonry.example')
  expect(() => connectionGoogleClient(config, builtIn)).toThrow(/must be "off" or an http:\/\/localhost address/)
})
