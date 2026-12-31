import { afterEach, expect, it, vi } from 'vitest'
import * as google from '@canonry/canonry-integration-google'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects } from '@canonry/canonry-db'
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
  const signIns = async (name: string, type = 'gsc') => (await app.inject({ url: `/projects/${name}/google/connections/${type}/sign-ins` })).json<{ signIns: unknown[] }>().signIns
  const reuse = (name: string, fromProject: string, type = 'gsc') => app.inject({ method: 'POST', url: `/projects/${name}/google/connections/${type}/reuse`, payload: { fromProject } })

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

  // A sign-in that Google ended changes nothing.
  connections.get('first.example:gsc')!.tokenExpiresAt = NOW
  refresh.mockRejectedValueOnce(new google.GoogleAuthError('Token refresh failed (400): {"error":"invalid_grant"}', 400))
  const ended = await reuse('second', 'first')
  expect(ended.statusCode).toBe(403)
  expect(ended.json().error).toMatchObject({ code: 'FORBIDDEN', details: { reason: 'gsc-reconnect' } })
  expect(connections.has('second.example:gsc')).toBe(false)

  // The first website disconnects while Google answers.
  const first = connections.get('first.example:gsc')!
  refresh.mockImplementationOnce(async () => {
    connections.set('first.example:gsc', { ...first, grantId: crypto.randomUUID(), refreshToken: 'another-account' })
    return { access_token: 'stale', expires_in: 3600, token_type: 'Bearer' }
  })
  expect((await reuse('second', 'first')).statusCode).toBe(409)
  expect(connections.has('second.example:gsc')).toBe(false)
  connections.set('first.example:gsc', first)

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
  expect(second.grantId).not.toBe(first.grantId)
  expect(connectionOutcomes(outcomes)).toEqual([{ integration: 'gsc', action: 'connect', status: 'succeeded', method: 'one_click', durationBucket: 'under_1s' }])
  expect(await signIns('second')).toEqual([])
  expect(await signIns('third')).toEqual([{ project: 'first', websites: ['first.example', 'second.example'] }])
  // The project that made the shared connection is the one that changes it.
  expect((await reuse('second-sibling', 'first')).statusCode).toBe(400)

  const disconnect = (name: string) => app.inject({ method: 'DELETE', url: `/projects/${name}/google/connections/gsc` })
  expect((await disconnect('first')).statusCode).toBe(204)
  expect(connections.get('second.example:gsc')).toMatchObject({ refreshToken: 'refresh-1', accessToken: 'access-2' })
  // A later reconnect of the first website can take the account back the same way.
  expect((await reuse('first', 'second')).statusCode).toBe(200)
  expect((await disconnect('second')).statusCode).toBe(204)
  expect(connections.get('first.example:gsc')).toMatchObject({ refreshToken: 'refresh-1' })
})
