import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import * as google from '@canonry/canonry-integration-google'
import { createTestDatabase } from '../../db/test/fixture.js'
import { gbpLocations, projects } from '@canonry/canonry-db'
import { exchangeCode, GoogleAuthError } from '@canonry/canonry-integration-google'
import { googleRoutes, type GoogleConnectionRecord } from '../src/google.js'
import { buildSignedGoogleOAuthState, GOOGLE_OAUTH_STATE_MAX_AGE_MS } from '../src/google-oauth-state.js'
import { connectionOutcomes, outcomeApp } from './outcome-capture.js'

const STATE_SECRET = 'test-secret-32-bytes-long-enough!'
const NOW = '2026-10-09T00:00:00.000Z'

async function harness(oneClick = false) {
  const db = createTestDatabase()
  db.insert(projects).values({
    id: 'proj-1', name: 'acme', displayName: 'Acme', canonicalDomain: 'acme.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
  }).run()
  const connections: GoogleConnectionRecord[] = []
  const { app, outcomes } = outcomeApp(db)
  await app.register(googleRoutes, {
    getGoogleAuthConfig: () => oneClick ? {} : { clientId: 'client-id.apps.googleusercontent.com', clientSecret: 'client-secret' },
    ...(oneClick ? { googleSignInService: 'https://connect.example' } : {}),
    googleConnectionStore: {
      listConnections: domain => connections.filter(c => c.domain === domain),
      getConnection: (domain, type) => connections.find(c => c.domain === domain && c.connectionType === type),
      upsertConnection: (connection) => {
        const index = connections.findIndex(c => c.domain === connection.domain && c.connectionType === connection.connectionType)
        if (index === -1) connections.push(connection)
        else connections[index] = connection
        return connection
      },
      updateConnection: (domain, type, patch) => {
        const existing = connections.find(c => c.domain === domain && c.connectionType === type)
        if (existing) Object.assign(existing, patch)
        return existing
      },
      deleteConnection: (domain, type) => {
        const index = connections.findIndex(c => c.domain === domain && c.connectionType === type)
        if (index === -1) return false
        connections.splice(index, 1)
        return true
      },
    },
    googleStateSecret: STATE_SECRET,
    publicUrl: 'https://canonry.example',
  })
  await app.ready()
  const connect = async (type: string, headers: Record<string, string> = {}) => {
    const res = await app.inject({ method: 'POST', url: '/projects/acme/google/connect', payload: { type }, headers })
    return new URL(res.json<{ authUrl: string }>().authUrl).searchParams.get('state')!
  }
  return { app, db, outcomes, connections, connect }
}

let current: Awaited<ReturnType<typeof harness>> | undefined
beforeEach(() => {
  vi.spyOn(google, 'exchangeCode').mockResolvedValue({
    access_token: 'access', refresh_token: 'refresh', expires_in: 3600, scope: 'scope-a', token_type: 'Bearer',
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await current?.app.close()
  current?.db.$client.close()
  current = undefined
})

describe('Google OAuth connection outcomes', () => {
  it('reports the redirect as started and the callback as succeeded, under the surface that started it', async () => {
    current = await harness()
    const state = await current.connect('gsc', { 'x-canonry-surface': 'cli', 'x-canonry-agent': 'codex', 'user-agent': 'canonry-cli/7.21.0' })
    const callback = await current.app.inject({ url: `/google/callback?code=abc&state=${state}` })
    expect(callback.statusCode).toBe(200)

    expect(connectionOutcomes(current.outcomes)).toEqual([
      { integration: 'gsc', action: 'connect', status: 'started', method: 'own_app' },
      { integration: 'gsc', action: 'connect', status: 'succeeded', method: 'own_app', surface: 'cli', agent: 'codex', durationBucket: 'under_1s' },
    ])
    // The start carries its request's raw labels; the callback carries the browser's.
    expect(current.outcomes[0]!.attribution).toEqual({ userAgent: 'canonry-cli/7.21.0', surfaceLabel: 'cli', agentLabel: 'codex' })
  })

  it('tells a one-click sign-in apart from start to property choice, without anything about the Google account', async () => {
    current = await harness(true)
    for (const [type, propertyId] of [['gsc', 'sc-domain:acme.example'], ['ga4', '123']] as const) {
      current.outcomes.length = 0
      await current.app.inject({ url: `/google/callback?error=access_denied&state=${await current.connect(type)}` })
      await current.app.inject({ url: `/google/callback?code=abc&state=${await current.connect(type)}` })
      await current.app.inject({ method: 'PUT', url: `/projects/acme/google/connections/${type}/property`, payload: { propertyId } })

      const oneClick = { integration: type, method: 'one_click' }
      expect(connectionOutcomes(current.outcomes)).toEqual([
        { ...oneClick, action: 'connect', status: 'started' },
        { ...oneClick, action: 'connect', status: 'cancelled', reasonCode: 'OAUTH_CANCELLED', durationBucket: 'under_1s' },
        { ...oneClick, action: 'connect', status: 'started' },
        { ...oneClick, action: 'connect', status: 'succeeded', durationBucket: 'under_1s' },
        { ...oneClick, action: 'select', status: 'succeeded', durationBucket: 'under_1s' },
      ])
    }
  })

  it('reports a second authorization of an existing connection as a reauth at both ends', async () => {
    current = await harness()
    await current.app.inject({ url: `/google/callback?code=abc&state=${await current.connect('ga4')}` })
    current.outcomes.length = 0

    await current.app.inject({ url: `/google/callback?code=def&state=${await current.connect('ga4')}` })
    expect(connectionOutcomes(current.outcomes)).toEqual([
      { integration: 'ga4', action: 'reauth', status: 'started', method: 'own_app' },
      { integration: 'ga4', action: 'reauth', status: 'succeeded', method: 'own_app', durationBucket: 'under_1s' },
    ])
  })

  it('tells a consent the user declined from one Google refused', async () => {
    current = await harness()
    const state = await current.connect('gbp')
    await current.app.inject({ url: `/google/callback?error=access_denied&state=${state}` })
    await current.app.inject({ url: `/google/callback?error=admin_policy_enforced&state=${state}` })

    expect(connectionOutcomes(current.outcomes).slice(1)).toEqual([
      { integration: 'gbp', action: 'connect', status: 'cancelled', method: 'own_app', reasonCode: 'OAUTH_CANCELLED', durationBucket: 'under_1s' },
      { integration: 'gbp', action: 'connect', status: 'failed', method: 'own_app', reasonCode: 'AUTH_DENIED', durationBucket: 'under_1s' },
    ])
  })

  it('reports an expired state as invalid for the integration it names, and nothing for a state with none', async () => {
    current = await harness()
    const expired = buildSignedGoogleOAuthState(
      { projectId: 'proj-1', projectName: 'acme', domain: 'acme.example', type: 'gsc', redirectUri: 'https://canonry.example/api/v1/google/callback' },
      STATE_SECRET,
      Date.now() - GOOGLE_OAUTH_STATE_MAX_AGE_MS - 1_000,
    )
    expect((await current.app.inject({ url: `/google/callback?code=abc&state=${expired}` })).statusCode).toBe(400)
    expect((await current.app.inject({ url: '/google/callback?code=abc&state=invalid-garbage' })).statusCode).toBe(400)

    expect(connectionOutcomes(current.outcomes)).toEqual([
      { integration: 'gsc', action: 'connect', status: 'failed', reasonCode: 'OAUTH_STATE_INVALID', durationBucket: 'under_1s' },
    ])
    expect(vi.mocked(exchangeCode)).not.toHaveBeenCalled()
  })

  it('classifies a failed code exchange by its status and class, never its message, under the action its start reported', async () => {
    current = await harness()
    await current.app.inject({ url: `/google/callback?code=abc&state=${await current.connect('gsc')}` })
    current.outcomes.length = 0
    vi.mocked(exchangeCode).mockRejectedValue(new GoogleAuthError('invalid_grant for https://canonry.example', 400))
    await current.app.inject({ url: `/google/callback?code=abc&state=${await current.connect('gsc')}` })

    expect(connectionOutcomes(current.outcomes)).toEqual([
      { integration: 'gsc', action: 'reauth', status: 'started', method: 'own_app' },
      { integration: 'gsc', action: 'reauth', status: 'failed', method: 'own_app', reasonCode: 'HTTP_4XX', errorName: 'GoogleAuthError', durationBucket: 'under_1s' },
    ])
  })

  it('reports a connection another project owns as already connected, and lets this one connect once that project left the domain', async () => {
    current = await harness()
    current.db.insert(projects).values({
      id: 'other-project', name: 'other', displayName: 'Other', canonicalDomain: 'acme.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
    }).run()
    // The other project connects while this one is on Google's consent screen.
    const state = await current.connect('gsc')
    current.connections.push({
      domain: 'acme.example', connectionType: 'gsc', propertyId: null, accessToken: 'a', refreshToken: 'r',
      tokenExpiresAt: NOW, scopes: [], createdByProjectId: 'other-project', createdAt: NOW, updatedAt: NOW,
    })
    const late = await current.app.inject({ url: `/google/callback?code=abc&state=${state}` })
    expect(late.statusCode).toBe(403)
    // From now on the refusal comes before the consent screen, for an administrator too.
    const refused = await current.app.inject({ method: 'POST', url: '/projects/acme/google/connect', payload: { type: 'gsc' } })
    expect(refused.statusCode).toBe(400)
    // The repair is a reconnect. A disconnect there would take the saved data away from both projects.
    expect(refused.json().error.message).toBe('This Google GSC connection is owned by a different project. Reconnect Google Search Console from the project that made the connection, which is another project with this domain. From the CLI: `canonry google connect <project>`. The saved data and property stay.')
    expect(late.payload).toBe(refused.json().error.message)

    expect(connectionOutcomes(current.outcomes)).toEqual([
      { integration: 'gsc', action: 'connect', status: 'started', method: 'own_app' },
      { integration: 'gsc', action: 'reauth', status: 'failed', method: 'own_app', reasonCode: 'ALREADY_CONNECTED', durationBucket: 'under_1s' },
      { integration: 'gsc', action: 'reauth', status: 'failed', reasonCode: 'ALREADY_CONNECTED', durationBucket: 'under_1s' },
    ])
    expect(current.connections).toMatchObject([{ accessToken: 'a', createdByProjectId: 'other-project' }])

    current.db.update(projects).set({ canonicalDomain: 'other.example' }).where(eq(projects.id, 'other-project')).run()
    const finish = async (harnessed: NonNullable<typeof current>) =>
      (await harnessed.app.inject({ url: `/google/callback?code=abc&state=${await harnessed.connect('gsc')}` })).statusCode
    // Google can leave the refresh token out. The one of the project before is another account's.
    const signedIn = { access_token: 'access', expires_in: 3600, scope: 'scope-a', token_type: 'Bearer' }
    for (const [answer, refreshToken] of [[{}, null], [{ refresh_token: 'own' }, 'own'], [{}, 'own']] as const) {
      vi.mocked(exchangeCode).mockResolvedValueOnce({ ...signedIn, ...answer })
      expect(await finish(current)).toBe(200)
      expect(current.connections).toMatchObject([{ accessToken: 'access', refreshToken, createdByProjectId: 'proj-1' }])
    }
  })

  it('reports nothing for a connect that names no Google integration', async () => {
    current = await harness()
    expect((await current.app.inject({ method: 'POST', url: '/projects/acme/google/connect', payload: { type: 'youtube' } })).statusCode).toBe(400)
    expect(current.outcomes).toEqual([])
  })

  it('reports property selection, disconnect, and both against a missing connection', async () => {
    current = await harness()
    await current.app.inject({ url: `/google/callback?code=abc&state=${await current.connect('gsc')}` })
    current.outcomes.length = 0

    await current.app.inject({ method: 'PUT', url: '/projects/acme/google/connections/gsc/property', payload: { propertyId: 'sc-domain:acme.example' } })
    await current.app.inject({ method: 'PUT', url: '/projects/acme/google/connections/ga4/property', payload: { propertyId: '123' } })
    await current.app.inject({ method: 'DELETE', url: '/projects/acme/google/connections/gsc' })
    await current.app.inject({ method: 'DELETE', url: '/projects/acme/google/connections/gsc' })
    await current.app.inject({ method: 'DELETE', url: '/projects/acme/google/connections/youtube' })

    expect(connectionOutcomes(current.outcomes)).toEqual([
      { integration: 'gsc', action: 'select', status: 'succeeded', method: 'own_app', durationBucket: 'under_1s' },
      { integration: 'ga4', action: 'select', status: 'failed', reasonCode: 'NOT_CONNECTED', durationBucket: 'under_1s' },
      { integration: 'gsc', action: 'disconnect', status: 'succeeded', durationBucket: 'under_1s' },
      { integration: 'gsc', action: 'disconnect', status: 'failed', reasonCode: 'NOT_CONNECTED', durationBucket: 'under_1s' },
    ])
  })

  it('reports Business Profile location selection and disconnect', async () => {
    current = await harness()
    current.db.insert(gbpLocations).values({
      id: 'loc-1', projectId: 'proj-1', accountName: 'accounts/1', locationName: 'locations/1', displayName: 'Acme HQ',
      createdAt: NOW, updatedAt: NOW,
    }).run()
    await current.app.inject({ url: `/google/callback?code=abc&state=${await current.connect('gbp')}` })
    current.outcomes.length = 0

    await current.app.inject({ method: 'PUT', url: `/projects/acme/gbp/locations/${encodeURIComponent('locations/1')}/selection`, payload: { selected: false } })
    await current.app.inject({ method: 'PUT', url: `/projects/acme/gbp/locations/${encodeURIComponent('locations/404')}/selection`, payload: { selected: true } })
    await current.app.inject({ method: 'DELETE', url: '/projects/acme/gbp/connection' })
    await current.app.inject({ method: 'DELETE', url: '/projects/acme/gbp/connection' })

    expect(connectionOutcomes(current.outcomes)).toEqual([
      { integration: 'gbp', action: 'select', status: 'succeeded', durationBucket: 'under_1s' },
      { integration: 'gbp', action: 'select', status: 'failed', reasonCode: 'NOT_FOUND', errorName: 'AppError', durationBucket: 'under_1s' },
      { integration: 'gbp', action: 'disconnect', status: 'succeeded', durationBucket: 'under_1s' },
      { integration: 'gbp', action: 'disconnect', status: 'cancelled', reasonCode: 'NOT_CONNECTED', durationBucket: 'under_1s' },
    ])
  })
})
