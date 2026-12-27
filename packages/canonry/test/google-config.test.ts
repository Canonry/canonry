import { afterEach, test, expect, vi } from 'vitest'

import type { CanonryConfig } from '../src/config.js'
import { readGoogleAppStamp } from '../scripts/google-app-stamp.js'
import {
  getConnectionGoogleAuth,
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

test('a sync signs in with the Google app that made the connection', () => {
  const canonry = { clientId: 'canonry-client', clientSecret: 'canonry-secret' }
  const own = { clientId: 'own-client', clientSecret: 'own-secret' }
  const config = makeConfig()
  setGoogleAuthConfig(config, own)
  const connection = { domain: 'example.com', connectionType: 'gsc' as const, createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z' }
  // Connections made before the built-in app existed used the saved one.
  expect(getConnectionGoogleAuth(config, connection)).toEqual(own)
  // A source build has no built-in app, so it cannot borrow the saved one either.
  expect(getConnectionGoogleAuth(config, { ...connection, googleApp: 'canonry' })).toEqual({})
  vi.stubEnv('CANONRY_GOOGLE_APP_CLIENT_ID', canonry.clientId)
  vi.stubEnv('CANONRY_GOOGLE_APP_CLIENT_SECRET', canonry.clientSecret)
  expect(getConnectionGoogleAuth(config, { ...connection, googleApp: 'canonry' })).toEqual(canonry)
})

test('a release build carries both values of the built-in Google app, or neither', () => {
  expect(readGoogleAppStamp({ CANONRY_GOOGLE_APP_CLIENT_ID: '', CANONRY_GOOGLE_APP_CLIENT_SECRET: '' })).toBeUndefined()
  expect(readGoogleAppStamp({ CANONRY_GOOGLE_APP_CLIENT_ID: 'id', CANONRY_GOOGLE_APP_CLIENT_SECRET: 'secret' })).toEqual({ clientId: 'id', clientSecret: 'secret' })
  expect(() => readGoogleAppStamp({ CANONRY_GOOGLE_APP_CLIENT_ID: 'id' })).toThrow(/Set both/)
})
