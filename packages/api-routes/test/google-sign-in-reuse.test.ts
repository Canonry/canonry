import { afterEach, expect, it, vi } from 'vitest'
import * as google from '@canonry/canonry-integration-google'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, projects } from '@canonry/canonry-db'
import { authPlugin, hashApiKey } from '../src/auth.js'
import { googleRoutes, type GoogleConnectionRecord } from '../src/google.js'
import { connectionOutcomes, outcomeApp } from './outcome-capture.js'

const NOW = '2026-12-31T00:00:00.000Z'
const LATER = '2099-01-01T00:00:00.000Z'

const db = createTestDatabase()
const { app, outcomes } = outcomeApp(db)
afterEach(async () => {
  vi.restoreAllMocks()
  await app.close()
  db.$client.close()
})

/** One operator with four projects on three websites, followed from the first reuse to a disconnect at each end. */
it('gives a second website its own copy of a sign-in, refuses what cannot be shared, and keeps each disconnect to one website', async () => {
  for (const [name, domain] of [['first', 'first.example'], ['second', 'second.example'], ['second-sibling', 'second.example'], ['third', 'third.example']]) {
    db.insert(projects).values({ id: `p-${name}`, name: name!, displayName: name!, canonicalDomain: domain!, country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW }).run()
  }
  // One key for the whole install, and one that may only use the second project.
  const keys = { admin: 'cnry_admin_key_for_reuse', second: 'cnry_second_key_for_reuse' }
  for (const [name, key] of Object.entries(keys)) {
    db.insert(apiKeys).values({ id: name, name, keyHash: hashApiKey(key), keyPrefix: key.slice(0, 9), scopes: ['*'], projectId: name === 'second' ? 'p-second' : null, createdAt: NOW }).run()
  }
  await authPlugin(app)
  const as = (key: keyof typeof keys) => ({ authorization: `Bearer ${keys[key]}`, host: 'localhost:4100' })
  const connections = new Map<string, GoogleConnectionRecord>()
  const key = (domain: string, type: string) => `${domain}:${type}`
  const signedIn = (domain: string, type: 'gsc' | 'ga4', patch: Partial<GoogleConnectionRecord> = {}): GoogleConnectionRecord => ({
    domain, connectionType: type, grantId: crypto.randomUUID(), propertyId: `sc-domain:${domain}`, sitemapUrl: `https://${domain}/sitemap.xml`,
    accessToken: 'access-1', refreshToken: 'refresh-1', googleApp: 'canonry', tokenExpiresAt: LATER, scopes: ['read'],
    createdByProjectId: `p-${domain.split('.')[0]}`, createdAt: NOW, updatedAt: NOW, ...patch,
  })
  connections.set('first.example:gsc', signedIn('first.example', 'gsc'))
  connections.set('third.example:gsc', signedIn('third.example', 'gsc', { refreshToken: 'own-app-refresh', googleApp: 'own' }))

  await app.register(googleRoutes, {
    googleSignInService: 'https://connect.example',
    googleConnectionStore: {
      listConnections: domain => [...connections.values()].filter(c => c.domain === domain),
      getConnection: (domain, type) => connections.get(key(domain, type)),
      upsertConnection: (connection) => { connections.set(key(connection.domain, connection.connectionType), connection); return connection },
      updateConnection: (domain, type, patch) => {
        const existing = connections.get(key(domain, type))
        return existing && Object.assign(existing, patch)
      },
      deleteConnection: (domain, type) => connections.delete(key(domain, type)),
    },
    googleStateSecret: 'test-secret-32-bytes-long-enough!',
  })
  const refresh = vi.spyOn(google, 'refreshAccessToken')
  const signIns = async (name: string, type = 'gsc') => (await app.inject({ url: `/projects/${name}/google/connections/${type}/sign-ins`, headers: as('admin') })).json<{ signIns: unknown[] }>().signIns
  const reuse = (name: string, fromProject: string, type = 'gsc', key: keyof typeof keys = 'admin') => app.inject({ method: 'POST', headers: as(key), url: `/projects/${name}/google/connections/${type}/reuse`, payload: { fromProject } })

  // The own app of the third website is not saved here, so nothing could renew its token.
  expect(await signIns('second')).toEqual([{ project: 'first', websites: ['first.example'] }])
  expect(await signIns('second', 'ga4')).toEqual([])
  for (const [name, from, type, message] of [
    ['second', 'second-sibling', 'gsc', '"second-sibling" and "second" are the same website, so they already share one Search Console connection.'],
    ['second', 'first', 'ga4', '"first" has no Google sign-in for Google Analytics.'],
    ['second', 'first', 'gbp', 'type must be "gsc" or "ga4"'],
  ] as const) {
    const refused = await reuse(name, from, type)
    expect(refused.statusCode).toBe(400)
    expect(refused.json().error).toMatchObject({ code: 'VALIDATION_ERROR', message })
  }

  // A key for one project neither sees the other websites nor takes their account. The same request works for an administrator below.
  for (const refused of [await app.inject({ url: '/projects/second/google/connections/gsc/sign-ins', headers: as('second') }), await reuse('second', 'first', 'gsc', 'second')]) {
    expect(refused.statusCode).toBe(403)
    expect(refused.json().error.code).toBe('FORBIDDEN')
    expect(refused.body).not.toContain('first.example')
  }
  expect(connections.has('second.example:gsc')).toBe(false)

  // A sign-in that Google ended changes nothing.
  connections.get('first.example:gsc')!.tokenExpiresAt = NOW
  refresh.mockRejectedValueOnce(new google.GoogleAuthError('Token refresh failed (400): {"error":"invalid_grant"}', 400))
  const ended = await reuse('second', 'first')
  expect(ended.statusCode).toBe(403)
  expect(ended.json().error).toMatchObject({ code: 'FORBIDDEN', details: { reason: 'gsc-reconnect' } })
  expect(connections.has('second.example:gsc')).toBe(false)

  // Someone finishes a Google sign-in on the second website while Google answers. Theirs stays.
  const newer = signedIn('second.example', 'gsc', { refreshToken: 'signed-in-meanwhile', createdByProjectId: 'p-second' })
  refresh.mockImplementationOnce(async () => {
    connections.set('second.example:gsc', newer)
    return { access_token: 'access-0', expires_in: 0, token_type: 'Bearer' }
  })
  const overtaken = await reuse('second', 'first')
  expect(overtaken.statusCode).toBe(409)
  expect(overtaken.json().error.code).toBe('OPERATION_IN_PROGRESS')
  expect(connections.get('second.example:gsc')).toEqual(newer)
  connections.delete('second.example:gsc')

  // A Google window left open cannot replace the account chosen here.
  const start = await app.inject({ method: 'POST', url: '/projects/second/google/connect', headers: as('admin'), payload: { type: 'gsc' } })
  const openWindow = new URL(start.json<{ authUrl: string }>().authUrl).searchParams.get('state')!
  const exchange = vi.spyOn(google, 'exchangeCode').mockResolvedValue({ access_token: 'late', refresh_token: 'late', expires_in: 3600, token_type: 'Bearer' })

  outcomes.length = 0
  refresh.mockResolvedValueOnce({ access_token: 'access-2', expires_in: 3600, token_type: 'Bearer' })
  const reused = await reuse('second', 'first')
  expect(reused.statusCode, reused.body).toBe(200)
  // The account comes along. The property and the sitemap belong to the first website.
  expect(reused.json()).toMatchObject({ domain: 'second.example', propertyId: null, sitemapUrl: null, googleApp: 'canonry' })
  expect(reused.body).not.toContain('access-2')
  expect(reused.body).not.toContain('refresh-1')
  const second = connections.get('second.example:gsc')!
  expect(second).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-1', createdByProjectId: 'p-second' })
  expect(second.grantId).not.toBe(connections.get('first.example:gsc')!.grantId)
  expect((await app.inject({ url: `/google/callback?code=late&state=${encodeURIComponent(openWindow)}` })).statusCode).toBe(400)
  expect(exchange).not.toHaveBeenCalled()
  expect(connections.get('second.example:gsc')).toEqual(second)
  expect(connectionOutcomes(outcomes).slice(0, 1)).toEqual([{ integration: 'gsc', action: 'connect', status: 'succeeded', method: 'one_click', durationBucket: 'under_1s' }])
  expect(await signIns('second')).toEqual([])
  expect(await signIns('third')).toEqual([{ project: 'first', websites: ['first.example', 'second.example'] }])
  // The project that made the shared connection is the one that changes it.
  expect((await reuse('second-sibling', 'first')).statusCode).toBe(400)

  const disconnect = (name: string) => app.inject({ method: 'DELETE', headers: as('admin'), url: `/projects/${name}/google/connections/gsc` })
  expect((await disconnect('first')).statusCode).toBe(204)
  expect(connections.get('second.example:gsc')).toMatchObject({ refreshToken: 'refresh-1', accessToken: 'access-2' })
  // A later reconnect of the first website can take the account back the same way.
  expect((await reuse('first', 'second')).statusCode).toBe(200)
  expect((await disconnect('second')).statusCode).toBe(204)
  expect(connections.get('first.example:gsc')).toMatchObject({ refreshToken: 'refresh-1' })
})
