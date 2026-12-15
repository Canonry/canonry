import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import Fastify from 'fastify'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { and, eq, getTableName, type Table } from 'drizzle-orm'
import { AppError, RunKinds, RunStatuses, type WebAnalyticsAiReferralsResponse, type WebAnalyticsConnectResponse, type WebAnalyticsStatusResponse, type WebAnalyticsSyncResponse } from '@canonry/canonry-contracts'
import { auditLog, createClient, measurementPlans, measurementPlanVersions, migrate, projects, runs, webAnalyticsAiReferrals, webAnalyticsDailyTotals } from '@canonry/canonry-db'
import { amplitudeProvider, findWebAnalyticsProvider, type WebAnalyticsProviderDefinition } from '@canonry/canonry-integration-web-analytics'
import { createFakeWebAnalyticsProvider, fakeAmplitude, FAKE_WEB_ANALYTICS_PROVIDER_ID, posthogFixture } from '@canonry/canonry-integration-web-analytics/testing'
import { webAnalyticsRoutes, type WebAnalyticsCredentialStore, type WebAnalyticsStoredConnection } from '../src/web-analytics.js'
import { measurementPlanV2Fixture, publishPlanV2 } from './measurement-plan-v2-fixture.js'

const API_KEY = 'amp-route-test-key'
const SECRET_KEY = 'amp-route-test-secret'
const NOW = new Date('2026-11-30T12:00:00.000Z')
const tmpDirs: string[] = []

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/** Keyed like the host's config.yaml store: project, provider and Property ('' project-wide). */
function memoryStore(): WebAnalyticsCredentialStore & { entries: WebAnalyticsStoredConnection[] } {
  const entries: WebAnalyticsStoredConnection[] = []
  const index = (projectId: string, provider: string, targetKey: string | undefined) => entries.findIndex(entry =>
    entry.projectId === projectId && entry.provider === provider && (entry.targetKey ?? '') === (targetKey ?? ''))
  return {
    entries,
    get: (projectId, provider, targetKey) => {
      const found = entries[index(projectId, provider, targetKey)]
      return found ? structuredClone(found) : undefined
    },
    list: projectId => entries.filter(entry => entry.projectId === projectId).map(entry => structuredClone(entry)),
    upsert: (connection) => {
      const at = index(connection.projectId, connection.provider, connection.targetKey)
      if (at === -1) entries.push(structuredClone(connection))
      else entries[at] = structuredClone(connection)
    },
    delete: (projectId, provider, targetKey) => {
      const at = index(projectId, provider, targetKey)
      if (at === -1) return false
      entries.splice(at, 1)
      return true
    },
  }
}

async function buildApp(options: { withoutStore?: boolean; providers?: WebAnalyticsProviderDefinition[]; fetchImpl?: typeof fetch; claimScheduledSync?: (projectName: string, kind: string) => boolean } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-analytics-routes-'))
  tmpDirs.push(tmpDir)
  const db = createClient(path.join(tmpDir, 'test.db'))
  migrate(db)
  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId,
    name: 'site',
    displayName: 'Site',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  }).run()

  const store = memoryStore()
  const amplitude = fakeAmplitude()
  const app = Fastify()
  app.decorate('db', db)
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) return reply.status(error.statusCode).send(error.toJSON())
    throw error
  })
  await app.register(webAnalyticsRoutes, {
    webAnalyticsCredentialStore: options.withoutStore ? undefined : store,
    webAnalyticsProviders: options.providers ?? [amplitudeProvider],
    webAnalyticsTransport: { fetchImpl: options.fetchImpl ?? amplitude.fetchImpl, sleep: async () => undefined },
    ...(options.claimScheduledSync ? { claimScheduledSync: options.claimScheduledSync } : {}),
    now: () => NOW,
  })
  await app.ready()
  return { app, db, store, projectId, amplitude }
}

const connectAmplitude = (app: Awaited<ReturnType<typeof buildApp>>['app'], credentials: Record<string, string> = { apiKey: API_KEY, secretKey: SECRET_KEY }, settings?: Record<string, string>) =>
  app.inject({ method: 'POST', url: '/projects/site/web-analytics/connect', payload: { provider: 'amplitude', credentials, ...(settings ? { settings } : {}) } })

describe('web analytics providers', () => {
  it('lists every served provider with its fields, never a value', async () => {
    const fake = createFakeWebAnalyticsProvider()
    const { app } = await buildApp({ providers: [amplitudeProvider, fake.provider] })
    const response = await app.inject({ method: 'GET', url: '/web-analytics/providers' })
    expect(response.statusCode).toBe(200)
    const body = response.json<{ providers: Array<{ id: string; countUnit: string; credentials: Array<{ key: string; kind: string }> }> }>()
    expect(body.providers.map(provider => [provider.id, provider.countUnit])).toEqual([['amplitude', 'page_views'], [FAKE_WEB_ANALYTICS_PROVIDER_ID, 'sessions']])
    expect(body.providers[0]!.credentials.map(field => [field.key, field.kind])).toEqual([['apiKey', 'secret'], ['secretKey', 'secret']])
  })
})

describe('web analytics connect', () => {
  it('verifies the key pair, stores it outside the database with every default setting, and never returns it', async () => {
    const { app, db, store, projectId, amplitude } = await buildApp()
    const response = await connectAmplitude(app)
    expect(response.statusCode).toBe(200)
    expect(response.body).not.toContain(API_KEY)
    expect(response.body).not.toContain(SECRET_KEY)
    const body = response.json<WebAnalyticsConnectResponse>()
    expect(body).toEqual({
      connection: {
        provider: 'amplitude',
        targetKey: null,
        displayName: 'Amplitude',
        countUnit: 'page_views',
        settings: { region: 'us', eventType: '[Amplitude] Page Viewed', pageProperty: '[Amplitude] Page URL', referrerProperty: 'referring_domain', utmSourceProperty: 'utm_source' },
        connectedAt: NOW.toISOString(),
        updatedAt: NOW.toISOString(),
        lastSync: null,
        dataFrom: null,
        dataThrough: null,
      },
      verification: { trackedEventSeen: true, notes: [] },
      clearedStoredData: false,
    })
    expect(amplitude.urls).toEqual(['https://amplitude.com/api/2/events/list'])
    expect(store.entries).toEqual([expect.objectContaining({ projectId, projectName: 'site', provider: 'amplitude', credentials: { apiKey: API_KEY, secretKey: SECRET_KEY } })])
    const audit = db.select().from(auditLog).where(eq(auditLog.projectId, projectId)).all()
    expect(audit.map(entry => [entry.action, entry.entityId])).toEqual([['web-analytics.connected', 'amplitude']])
    expect(JSON.stringify(audit)).not.toContain(SECRET_KEY)
  })

  it('refuses a missing credential or an unknown provider without echoing what was sent', async () => {
    const { app, store } = await buildApp()
    const missing = await connectAmplitude(app, { apiKey: API_KEY })
    expect(missing.statusCode).toBe(400)
    expect(missing.json<{ error: { message: string } }>().error.message).toBe('Amplitude secretKey is required.')
    const unknown = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/connect', payload: { provider: 'mixpanel', credentials: { token: SECRET_KEY } } })
    expect(unknown.statusCode).toBe(400)
    expect(unknown.json<{ error: { message: string } }>().error.message).toBe('Unknown web analytics provider "mixpanel". Available: amplitude.')
    expect(unknown.body).not.toContain(SECRET_KEY)
    const malformed = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/connect', payload: { provider: 'amplitude', credentials: { apiKey: 42, secretKey: SECRET_KEY } } })
    expect(malformed.statusCode).toBe(400)
    expect(malformed.body).not.toContain(SECRET_KEY)
    expect(store.entries).toEqual([])
  })

  it('stores nothing when the provider refuses the credentials and gives generic remediation', async () => {
    const refusing = (async () => new Response('Invalid API key', { status: 403 })) as typeof fetch
    const { app, store } = await buildApp({ fetchImpl: refusing })
    const response = await connectAmplitude(app)
    expect(response.statusCode).toBe(400)
    const error = response.json<{ error: { code: string; message: string; details: Record<string, unknown> } }>().error
    expect(error.code).toBe('VALIDATION_ERROR')
    expect(error.message).toBe('Could not verify the Amplitude connection: Amplitude refused the credentials (HTTP 403). Check the provider credentials and connection settings before reconnecting. For connection options, run `canonry web-analytics connect --help`.')
    expect(error.details).toMatchObject({ reason: 'web-analytics-credentials-refused', upstreamStatus: 403 })
    expect(store.entries).toEqual([])
  })

  it('uses an explicit setup credential during connect and preserves existing counts when it rotates or verification fails', async () => {
    const { provider: fake } = createFakeWebAnalyticsProvider()
    const provider: WebAnalyticsProviderDefinition = {
      ...fake,
      descriptor: {
        ...fake.descriptor,
        credentials: [
          ...fake.descriptor.credentials,
          { key: 'setupToken', label: 'Setup token', description: 'Used only during setup.', kind: 'secret', required: false, identifiesSource: false },
        ],
      },
      setupCredentialKeys: ['setupToken'],
      verify: async (connection, context) => {
        if (connection.credentials.setupToken) {
          if (!context.createJson) throw new Error('Expected setup transport')
          await context.createJson({
            url: 'https://analytics.example/api/session-reports',
            headers: { Authorization: `Bearer ${connection.credentials.setupToken}` },
            operation: 'create session report',
          }, { name: 'example-session-report', dimensions: ['day', 'referrer', 'entry_page'] })
        }
        return { trackedEventSeen: true, notes: [] }
      },
      fetchAiReferrals: async (connection, range, context) => {
        expect(connection.credentials).toEqual({ token: 'route-test-read-value' })
        expect(context.createJson).toBeUndefined()
        return fake.fetchAiReferrals(connection, range, context)
      },
    }
    const requests: Request[] = []
    let failure = false
    const { app, db, projectId, store } = await buildApp({
      providers: [provider],
      fetchImpl: async (input, init) => {
        const request = new Request(input, init)
        requests.push(request)
        return failure
          ? Response.json({ error: `Invalid setup scope for ${request.headers.get('authorization')}` }, { status: 500 })
          : Response.json({ id: 'example-session-report' }, { status: 201 })
      },
    })
    const connect = (setupToken: string) => app.inject({
      method: 'POST',
      url: '/projects/site/web-analytics/connect',
      payload: { provider: provider.descriptor.id, credentials: { token: 'route-test-read-value', setupToken } },
    })
    const initial = await connect('route-initial-setup-secret')
    expect(initial.statusCode).toBe(200)
    expect(initial.body).not.toContain('route-initial-setup-secret')
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ method: 'POST', redirect: 'manual', url: 'https://analytics.example/api/session-reports' })
    expect(requests[0]!.headers.get('authorization')).toBe('Bearer route-initial-setup-secret')
    expect(requests[0]!.headers.get('content-type')).toBe('application/json')
    expect(await requests[0]!.json()).toEqual({ name: 'example-session-report', dimensions: ['day', 'referrer', 'entry_page'] })
    expect(store.get(projectId, provider.descriptor.id)?.credentials).toEqual({ token: 'route-test-read-value' })
    const sync = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 2 } })
    expect(sync.statusCode).toBe(200)
    expect(db.select().from(webAnalyticsDailyTotals).all()).toHaveLength(2)
    const rotated = await connect('route-replacement-setup-secret')
    expect(rotated.statusCode).toBe(200)
    expect(rotated.json()).toMatchObject({ clearedStoredData: false, connection: { lastSync: { status: RunStatuses.completed } } })
    const saved = store.get(projectId, provider.descriptor.id)
    expect(saved?.credentials).toEqual({ token: 'route-test-read-value' })
    failure = true
    const refused = await connect('route-rejected-setup-secret')
    expect(refused.statusCode).toBe(502)
    expect(refused.json()).toMatchObject({ error: { code: 'PROVIDER_ERROR', details: { provider: provider.descriptor.id } } })
    expect(refused.body).not.toContain('route-rejected-setup-secret')
    expect(requests).toHaveLength(3)
    expect(store.get(projectId, provider.descriptor.id)).toEqual(saved)
    expect(db.select().from(webAnalyticsDailyTotals).all()).toHaveLength(2)
  })

  it('keeps stored counts for a rotated secret and clears them for another project key', async () => {
    const { app, db, projectId } = await buildApp()
    await connectAmplitude(app)
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    const storedRows = () => db.select().from(webAnalyticsAiReferrals).where(eq(webAnalyticsAiReferrals.projectId, projectId)).all().length
    expect(storedRows()).toBe(12)

    const rotated = await connectAmplitude(app, { apiKey: API_KEY, secretKey: 'rotated-secret' })
    expect(rotated.json<WebAnalyticsConnectResponse>()).toMatchObject({
      clearedStoredData: false, connection: { lastSync: { status: RunStatuses.completed } },
    })
    expect(storedRows()).toBe(12)

    const otherProject = await connectAmplitude(app, { apiKey: 'another-project-key', secretKey: 'rotated-secret' })
    expect(otherProject.json<WebAnalyticsConnectResponse>()).toMatchObject({ clearedStoredData: true, connection: { connectedAt: NOW.toISOString(), lastSync: null } })
    const read = async () => (await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals?provider=amplitude' })).json<WebAnalyticsAiReferralsResponse>()
    expect((await read()).lastSyncedAt).toBeNull()
    expect(storedRows()).toBe(0)
    expect(db.select().from(webAnalyticsDailyTotals).where(eq(webAnalyticsDailyTotals.projectId, projectId)).all()).toEqual([])
  })
})

describe('web analytics reconnect to another account', () => {
  it('isolates a same-clock reconnect from the earlier completed and in-flight runs', async () => {
    const amplitude = fakeAmplitude()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let hold = false
    const { app, db } = await buildApp({
      fetchImpl: async (input, init) => {
        if (hold) {
          hold = false
          started.resolve()
          await release.promise
        }
        return amplitude.fetchImpl(input, init)
      },
    })
    const sync = () => app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    const read = async () => (await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals?provider=amplitude' })).json<WebAnalyticsAiReferralsResponse>()
    await connectAmplitude(app)
    expect((await sync()).statusCode).toBe(200)
    hold = true
    const stale = sync()
    await started.promise
    await app.inject({ method: 'DELETE', url: '/projects/site/web-analytics/connections/amplitude' })
    const disconnected = await read()
    const reconnected = await connectAmplitude(app)
    release.resolve()
    expect((await stale).json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR', details: { reason: 'web-analytics-connection-changed' } },
    })
    expect(disconnected.lastSyncedAt).toBeNull()
    expect(reconnected.json<WebAnalyticsConnectResponse>().connection.lastSync).toBeNull()
    expect((await read()).lastSyncedAt).toBeNull()
    expect(db.select().from(webAnalyticsDailyTotals).all()).toEqual([])
    const fresh = (await sync()).json<WebAnalyticsSyncResponse>().syncs[0]!
    const status = await app.inject({ method: 'GET', url: '/projects/site/web-analytics/status' })
    expect(status.json<WebAnalyticsStatusResponse>().connections[0]?.lastSync?.runId).toBe(fresh.runId)
    expect((await read()).lastSyncedAt).toBe(NOW.toISOString())
  })

  it('leaves none of the old account\'s counts when the request fails right after saving the new account', async () => {
    const { app, db, store, projectId } = await buildApp()
    await connectAmplitude(app)
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    expect(db.select().from(webAnalyticsAiReferrals).where(eq(webAnalyticsAiReferrals.projectId, projectId)).all()).toHaveLength(12)

    // The new credential is saved, then the request stops (a crash, a failed write after it).
    const upsert = store.upsert
    store.upsert = (connection) => {
      upsert(connection)
      throw new Error('stopped after saving the credential')
    }
    const reconnect = await connectAmplitude(app, { apiKey: 'another-project-key', secretKey: SECRET_KEY })
    expect(reconnect.statusCode).toBe(500)
    expect(store.get(projectId, 'amplitude')?.credentials.apiKey).toBe('another-project-key')
    expect(db.select().from(webAnalyticsAiReferrals).where(eq(webAnalyticsAiReferrals.projectId, projectId)).all()).toEqual([])
    expect(db.select().from(webAnalyticsDailyTotals).where(eq(webAnalyticsDailyTotals.projectId, projectId)).all()).toEqual([])
  })
})

describe('web analytics sync', () => {
  it('stores daily totals and classified AI rows in one completed run, and a resync replaces them', async () => {
    const { app, db, projectId, amplitude } = await buildApp()
    await connectAmplitude(app)
    const response = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    expect(response.statusCode).toBe(200)
    const [sync] = response.json<WebAnalyticsSyncResponse>().syncs
    expect(sync).toMatchObject({
      provider: 'amplitude',
      startDate: '2026-11-28',
      endDate: '2026-11-30',
      days: 3,
      requestedDays: 3,
      clamped: false,
      totalDays: 3,
      aiReferralRows: 12,
      aiReferralCount: 45,
      requests: 6,
      breakdownCapped: false,
    })
    const run = db.select().from(runs).where(eq(runs.id, sync!.runId)).get()!
    expect(run).toMatchObject({ kind: RunKinds['web-analytics-sync'], status: RunStatuses.completed, sourceId: 'amplitude', trigger: 'manual' })
    expect(run.syncSummary).toEqual({ type: 'web-analytics', provider: 'amplitude', targetKey: null, days: 3, startDate: '2026-11-28', endDate: '2026-11-30', totalDays: 3, incompleteDays: 0, droppedDays: 0, aiReferralRows: 12, aiReferralCount: 45, requests: 6, breakdownCapped: false })
    // Every request read aggregates; none carried the keys in its URL.
    for (const url of amplitude.urls.slice(1)) {
      expect(new URL(url).pathname).toBe('/api/2/events/segmentation')
      expect(url).not.toContain(API_KEY)
    }

    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    const totals = db.select().from(webAnalyticsDailyTotals).where(eq(webAnalyticsDailyTotals.projectId, projectId)).all()
    expect(totals.map(day => [day.date, day.count]).sort()).toEqual([['2026-11-28', 1200], ['2026-11-29', 1350], ['2026-11-30', 980]])
    expect(db.select().from(webAnalyticsAiReferrals).where(eq(webAnalyticsAiReferrals.projectId, projectId)).all()).toHaveLength(12)
    const stored = db.select().from(webAnalyticsAiReferrals).where(and(eq(webAnalyticsAiReferrals.projectId, projectId), eq(webAnalyticsAiReferrals.landingPage, '/pricing'))).all()
    expect(stored.every(row => row.landingPageNormalized === '/pricing')).toBe(true)
  })

  it('answers INTEGRATION_NOT_CONNECTED when no provider is connected, so the daily refresh skips it', async () => {
    const { app } = await buildApp()
    const response = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: {} })
    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatchObject({
      code: 'INTEGRATION_NOT_CONNECTED',
      details: { remediation: 'Run `canonry web-analytics connect site --provider <id> --credentials-file <path>`.' },
    })
  })

  it('fails the run with the provider error and names it in the response after the retries run out', async () => {
    let failing = false
    const amplitude = fakeAmplitude()
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => (
      failing ? new Response(JSON.stringify({ error: 'upstream unavailable' }), { status: 503 }) : amplitude.fetchImpl(input, init)
    )) as typeof fetch
    const { app, db, projectId } = await buildApp({ fetchImpl })
    await connectAmplitude(app)
    failing = true
    const response = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    expect(response.statusCode).toBe(502)
    const error = response.json<{ error: { code: string; message: string; details: { runId: string; provider: string } } }>().error
    expect(error.code).toBe('PROVIDER_ERROR')
    expect(error.message).toBe('Amplitude sync failed: Amplitude event segmentation failed (HTTP 503): upstream unavailable')
    const run = db.select().from(runs).where(eq(runs.id, error.details.runId)).get()!
    expect(run).toMatchObject({ status: RunStatuses.failed, error: error.message, projectId })
    expect(db.select().from(webAnalyticsDailyTotals).all()).toEqual([])
  })

  it('discards a sync whose connection changed to another source while the provider answered', async () => {
    const fake = createFakeWebAnalyticsProvider()
    const during: { change?: () => void } = {}
    const provider: WebAnalyticsProviderDefinition = {
      ...fake.provider,
      fetchAiReferrals: async (connection, range, context) => {
        const report = await fake.provider.fetchAiReferrals(connection, range, context)
        during.change?.()
        return report
      },
    }
    const { app, db, store, projectId } = await buildApp({ providers: [provider] })
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/connect', payload: { provider: FAKE_WEB_ANALYTICS_PROVIDER_ID, credentials: { token: 't1' } } })
    // Another request reconnects the project to a different source mid-sync.
    during.change = () => {
      const current = store.get(projectId, FAKE_WEB_ANALYTICS_PROVIDER_ID)!
      store.upsert({ ...current, credentials: { token: 't2' }, connectedAt: '2026-11-30T12:00:01.000Z' })
    }
    const response = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 2 } })
    expect(response.statusCode).toBe(400)
    const error = response.json<{ error: { message: string; details: { runId: string } } }>().error
    expect(error.message).toBe('The Fake Analytics connection changed during the sync; run the sync again.')
    expect(db.select().from(runs).where(eq(runs.id, error.details.runId)).get()).toMatchObject({ status: RunStatuses.failed })
    expect(db.select().from(webAnalyticsDailyTotals).all()).toEqual([])
    expect(db.select().from(webAnalyticsAiReferrals).all()).toEqual([])
  })
})

describe('web analytics sync ownership', () => {
  /** What POST /runs/:id/cancel does: a conditional write from running to cancelled. */
  const cancelRunningSyncs = (db: Awaited<ReturnType<typeof buildApp>>['db']) => db.update(runs)
    .set({ status: RunStatuses.cancelled, finishedAt: NOW.toISOString(), error: 'Cancelled by user' })
    .where(and(eq(runs.kind, RunKinds['web-analytics-sync']), eq(runs.status, RunStatuses.running))).run()

  it('stores nothing and leaves the run cancelled when it is cancelled while the provider answers', async () => {
    const fake = createFakeWebAnalyticsProvider()
    const during: { cancel?: () => void } = {}
    const provider: WebAnalyticsProviderDefinition = {
      ...fake.provider,
      fetchAiReferrals: async (connection, range, context) => {
        const report = await fake.provider.fetchAiReferrals(connection, range, context)
        during.cancel?.()
        return report
      },
    }
    const { app, db } = await buildApp({ providers: [provider] })
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/connect', payload: { provider: FAKE_WEB_ANALYTICS_PROVIDER_ID, credentials: { token: 't' } } })
    during.cancel = () => cancelRunningSyncs(db)
    const response = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 2 } })
    expect(response.statusCode).toBe(409)
    const error = response.json<{ error: { code: string; details: { runId: string; reason: string } } }>().error
    expect(error).toMatchObject({ code: 'RUN_CANCELLED', details: { reason: 'cancelled' } })
    expect(db.select().from(runs).where(eq(runs.id, error.details.runId)).get()).toMatchObject({ status: RunStatuses.cancelled, error: 'Cancelled by user' })
    expect(db.select().from(webAnalyticsDailyTotals).all()).toEqual([])
    expect(db.select().from(webAnalyticsAiReferrals).all()).toEqual([])
  })

  it('makes no further provider request once its run is cancelled', async () => {
    const amplitude = fakeAmplitude()
    const holder: { db?: Awaited<ReturnType<typeof buildApp>>['db'] } = {}
    let segmentationRequests = 0
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/events/segmentation') && ++segmentationRequests === 1) cancelRunningSyncs(holder.db!)
      return amplitude.fetchImpl(input, init)
    }) as typeof fetch
    const { app, db } = await buildApp({ fetchImpl })
    holder.db = db
    await connectAmplitude(app)
    const response = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    expect(response.json<{ error: { code: string } }>().error.code).toBe('RUN_CANCELLED')
    expect(segmentationRequests).toBe(1)
  })

  it('never lets an older sync overwrite the rows of a newer one', async () => {
    let releaseOlder!: () => void
    const olderGate = new Promise<void>((resolve) => { releaseOlder = resolve })
    let calls = 0
    const fake = createFakeWebAnalyticsProvider()
    const provider: WebAnalyticsProviderDefinition = {
      ...fake.provider,
      fetchAiReferrals: async (_connection, range) => {
        const call = ++calls
        if (call === 1) await olderGate
        return {
          dailyTotals: [{ date: range.endDate, count: 100 }],
          rows: [{ date: range.endDate, signal: 'source', source: 'chatgpt.com', landingPage: '/a', count: call === 1 ? 7 : 9 }],
          breakdownCapped: false,
        }
      },
    }
    const { app, db } = await buildApp({ providers: [provider] })
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/connect', payload: { provider: FAKE_WEB_ANALYTICS_PROVIDER_ID, credentials: { token: 't' } } })
    const older = app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 1 } })
    await vi.waitFor(() => expect(calls).toBe(1))
    const newer = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 1 } })
    expect(newer.statusCode).toBe(200)
    const newerRunId = newer.json<WebAnalyticsSyncResponse>().syncs[0]!.runId
    releaseOlder()
    const olderResponse = await older
    expect(olderResponse.statusCode).toBe(409)
    const error = olderResponse.json<{ error: { code: string; details: { runId: string; reason: string; supersededBy: string } } }>().error
    expect(error).toMatchObject({ code: 'RUN_CANCELLED', details: { reason: 'superseded', supersededBy: newerRunId } })
    expect(db.select({ count: webAnalyticsAiReferrals.count }).from(webAnalyticsAiReferrals).all()).toEqual([{ count: 9 }])
    expect(db.select({ status: runs.status }).from(runs).where(eq(runs.id, error.details.runId)).get()).toEqual({ status: RunStatuses.cancelled })
    expect(db.select({ status: runs.status }).from(runs).where(eq(runs.id, newerRunId)).get()).toEqual({ status: RunStatuses.completed })
  })
})

describe('web analytics ai-referrals read', () => {
  it('reports totals, shares, engines, sources, landing pages and unmeasured days from stored rows only', async () => {
    const { app, amplitude } = await buildApp()
    await connectAmplitude(app)
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    const requestsBefore = amplitude.urls.length
    const response = await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals?startDate=2026-11-27&endDate=2026-12-01&limit=3' })
    expect(response.statusCode).toBe(200)
    expect(amplitude.urls).toHaveLength(requestsBefore)
    const body = response.json<WebAnalyticsAiReferralsResponse>()
    expect(body).toMatchObject({
      provider: 'amplitude',
      targetKey: null,
      attribution: 'connection',
      unattributedAiReferrals: null,
      countUnit: 'page_views',
      range: { startDate: '2026-11-27', endDate: '2026-12-01' },
      lastSyncedAt: NOW.toISOString(),
      measuredDays: 3,
      // 45 AI page views of 1200 + 1350 + 980 = 3530.
      totals: { aiReferrals: 45, siteTotal: 3530, aiShare: 0.01274788 },
      landingPagesTotal: 5,
    })
    expect(body.engines).toEqual([
      { engine: 'chatgpt', label: 'ChatGPT', count: 40, share: 0.88888889 },
      { engine: 'perplexity', label: 'Perplexity', count: 5, share: 0.11111111 },
    ])
    expect(body.sources).toEqual([
      { signal: 'referrer', source: 'chatgpt.com', engine: 'chatgpt', count: 34 },
      { signal: 'utm', source: 'chatgpt.com', engine: 'chatgpt', count: 6 },
      { signal: 'referrer', source: 'www.perplexity.ai', engine: 'perplexity', count: 5 },
    ])
    expect(body.days).toEqual([
      { date: '2026-11-27', measured: false, complete: false, aiReferrals: null, siteTotal: null, byEngine: {} },
      { date: '2026-11-28', measured: true, complete: true, aiReferrals: 21, siteTotal: 1200, byEngine: { chatgpt: 18, perplexity: 3 } },
      { date: '2026-11-29', measured: true, complete: true, aiReferrals: 11, siteTotal: 1350, byEngine: { chatgpt: 11 } },
      { date: '2026-11-30', measured: true, complete: true, aiReferrals: 13, siteTotal: 980, byEngine: { chatgpt: 11, perplexity: 2 } },
      { date: '2026-12-01', measured: false, complete: false, aiReferrals: null, siteTotal: null, byEngine: {} },
    ])
    // /pricing 8+5+7 referrer + 3+2 utm = 25; / 13; /blog/guide 5; (other) 1; (not set) 1.
    expect(body.landingPages).toEqual([
      { host: 'www.example.com', landingPage: '/pricing', count: 25, share: 0.55555556, engines: [{ engine: 'chatgpt', count: 25 }] },
      { host: 'www.example.com', landingPage: '/', count: 13, share: 0.28888889, engines: [{ engine: 'chatgpt', count: 13 }] },
      { host: 'www.example.com', landingPage: '/blog/guide', count: 5, share: 0.11111111, engines: [{ engine: 'perplexity', count: 5 }] },
    ])
    // Days add up to the total, and engines to each day.
    expect(body.days.reduce((sum, day) => sum + (day.aiReferrals ?? 0), 0)).toBe(body.totals.aiReferrals)
    for (const day of body.days) expect(Object.values(day.byEngine).reduce((sum, count) => sum + count, 0)).toBe(day.aiReferrals ?? 0)
  })

  it('computes AI share only on dates both Amplitude source groups returned', async () => {
    const amplitude = fakeAmplitude()
    const { app } = await buildApp({
      fetchImpl: async (input, init) => {
        const event = JSON.parse(new URL(String(input)).searchParams.get('e') ?? '{}') as { group_by?: { value: string }[] }
        const key = event.group_by?.[0]?.value
        if (key === 'referring_domain' || key === 'utm_source') {
          const referrer = key === 'referring_domain'
          return Response.json({ data: {
            series: referrer ? [[14, 9]] : [[2, 0]],
            seriesLabels: [[0, 'chatgpt.com']],
            seriesCollapsed: [[{ value: referrer ? 23 : 2 }]],
            xValues: referrer ? ['2026-11-28', '2026-11-29'] : ['2026-11-29', '2026-11-30'],
          } })
        }
        return amplitude.fetchImpl(input, init)
      },
    })
    await connectAmplitude(app)
    const sync = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    expect(sync.statusCode).toBe(200)
    const read = await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals?startDate=2026-11-28&endDate=2026-11-30' })
    const report = read.json<WebAnalyticsAiReferralsResponse>()
    expect(report).toMatchObject({ measuredDays: 1, incompleteDays: 2, totals: { aiReferrals: 11, siteTotal: 1350, aiShare: 0.00814815 } })
    expect(report.days.map(day => day.aiReferrals)).toEqual([null, 11, null])
  })

  it('never reports a day as a measured zero or an impossible count when the provider answered it incompletely or inconsistently', async () => {
    const provider = createFakeWebAnalyticsProvider({
      report: () => ({
        dailyTotals: [
          { date: '2026-11-28', count: 10 },
          { date: '2026-11-29', count: 50, aiComplete: false },
          { date: '2026-11-30', count: 40 },
        ],
        rows: [
          // 11 AI referrals from 10 page views: read at different moments.
          { date: '2026-11-28', signal: 'source', source: 'chatgpt.com', landingPage: '/a', count: 11 },
          // A cut source list: only a lower bound.
          { date: '2026-11-29', signal: 'source', source: 'chatgpt.com', landingPage: '/a', count: 2 },
          { date: '2026-11-30', signal: 'source', source: 'chatgpt.com', landingPage: '/a', count: 4 },
        ],
        breakdownCapped: true,
      }),
    })
    const { app } = await buildApp({ providers: [provider.provider] })
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/connect', payload: { provider: FAKE_WEB_ANALYTICS_PROVIDER_ID, credentials: { token: 't' } } })
    const sync = (await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })).json<WebAnalyticsSyncResponse>()
    expect(sync.syncs[0]).toMatchObject({ totalDays: 2, incompleteDays: 1, droppedDays: 1, aiReferralCount: 6 })
    const read = (await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals?startDate=2026-11-28&endDate=2026-11-30' })).json<WebAnalyticsAiReferralsResponse>()
    expect(read.days).toEqual([
      { date: '2026-11-28', measured: false, complete: false, aiReferrals: null, siteTotal: null, byEngine: {} },
      { date: '2026-11-29', measured: true, complete: false, aiReferrals: null, siteTotal: 50, byEngine: {} },
      { date: '2026-11-30', measured: true, complete: true, aiReferrals: 4, siteTotal: 40, byEngine: { chatgpt: 4 } },
    ])
    expect(read).toMatchObject({ measuredDays: 1, incompleteDays: 1, totals: { aiReferrals: 4, siteTotal: 40, aiShare: 0.1 } })
    expect(read.engines).toEqual([{ engine: 'chatgpt', label: 'ChatGPT', count: 4, share: 1 }])
  })

  it('reads a measured zero as zero and a range with no synced day as unmeasured', async () => {
    const quiet = createFakeWebAnalyticsProvider({ report: range => ({ dailyTotals: [{ date: range.endDate, count: 40 }], rows: [], breakdownCapped: false }) })
    const { app } = await buildApp({ providers: [quiet.provider] })
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/connect', payload: { provider: FAKE_WEB_ANALYTICS_PROVIDER_ID, credentials: { token: 't' } } })
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 1 } })
    const measured = (await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals?startDate=2026-11-30&endDate=2026-11-30' })).json<WebAnalyticsAiReferralsResponse>()
    expect(measured).toMatchObject({ countUnit: 'sessions', measuredDays: 1, totals: { aiReferrals: 0, siteTotal: 40, aiShare: 0 } })
    const unsynced = (await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals?startDate=2026-10-01&endDate=2026-10-02' })).json<WebAnalyticsAiReferralsResponse>()
    expect(unsynced).toMatchObject({ measuredDays: 0, totals: { aiReferrals: 0, siteTotal: null, aiShare: null } })
    expect(unsynced.days.every(day => !day.measured && day.aiReferrals === null)).toBe(true)
  })

  it('records one scheduled claim on every provider run of the request', async () => {
    const claims = new Set(['site\u0000web-analytics-sync'])
    const fake = createFakeWebAnalyticsProvider()
    const { app, db } = await buildApp({ providers: [amplitudeProvider, fake.provider], claimScheduledSync: (projectName, kind) => claims.delete(`${projectName}\u0000${kind}`) })
    await connectAmplitude(app)
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/connect', payload: { provider: FAKE_WEB_ANALYTICS_PROVIDER_ID, credentials: { token: 't' } } })
    const sync = (await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })).json<WebAnalyticsSyncResponse>()
    expect(sync.syncs.map(entry => db.select().from(runs).where(eq(runs.id, entry.runId)).get()?.trigger)).toEqual(['scheduled', 'scheduled'])
  })

  it('needs a provider when two are connected, and syncs both when none is named', async () => {
    const fake = createFakeWebAnalyticsProvider()
    const { app } = await buildApp({ providers: [amplitudeProvider, fake.provider] })
    await connectAmplitude(app)
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/connect', payload: { provider: FAKE_WEB_ANALYTICS_PROVIDER_ID, credentials: { token: 't' } } })
    const sync = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    expect(sync.json<WebAnalyticsSyncResponse>().syncs.map(entry => entry.provider)).toEqual(['amplitude', FAKE_WEB_ANALYTICS_PROVIDER_ID])
    const ambiguous = await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals' })
    expect(ambiguous.statusCode).toBe(400)
    expect(ambiguous.body).toContain(`more than one web analytics provider (amplitude, ${FAKE_WEB_ANALYTICS_PROVIDER_ID})`)
    const fakeRead = await app.inject({ method: 'GET', url: `/projects/site/web-analytics/ai-referrals?provider=${FAKE_WEB_ANALYTICS_PROVIDER_ID}&startDate=2026-11-28&endDate=2026-11-30` })
    expect(fakeRead.json<WebAnalyticsAiReferralsResponse>()).toMatchObject({ countUnit: 'sessions', totals: { aiReferrals: 9, siteTotal: 300 }, sources: [{ signal: 'source', source: 'chatgpt.com', engine: 'chatgpt', count: 9 }] })
  })
})

describe('web analytics ai-referrals range', () => {
  it('reads a rolling window as that many days ending today', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    onTestFinished(() => { vi.useRealTimers() })
    const { app } = await buildApp()
    await connectAmplitude(app)
    const thirty = (await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals' })).json<WebAnalyticsAiReferralsResponse>()
    expect(thirty.days).toHaveLength(30)
    expect(thirty.range).toEqual({ startDate: '2026-11-01', endDate: '2026-11-30', window: '30d' })
    const seven = (await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals?window=7d' })).json<WebAnalyticsAiReferralsResponse>()
    expect(seven.days.map(day => day.date)).toEqual(['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'])
  })

  it('refuses a range longer than ten years before reading any stored row', async () => {
    const { app, db } = await buildApp()
    await connectAmplitude(app)
    const tablesRead: string[] = []
    const select = db.select.bind(db)
    vi.spyOn(db, 'select').mockImplementation(((...args: Parameters<typeof db.select>) => {
      const builder = select(...args)
      const from = builder.from.bind(builder)
      builder.from = ((table: Parameters<typeof from>[0]) => {
        tablesRead.push(getTableName(table as Table))
        return from(table)
      }) as typeof builder.from
      return builder
    }) as typeof db.select)
    const response = await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals?startDate=1900-01-01&endDate=2026-11-30' })
    expect(response.statusCode).toBe(400)
    expect(response.json<{ error: { message: string } }>().error.message).toBe('Choose a range of at most 3660 days.')
    expect(tablesRead.filter(table => table.startsWith('web_analytics_'))).toEqual([])
  })
})

describe('web analytics Properties of an Advanced portfolio', () => {
  /** Two Properties on two sites: harbor on harbor.example, bayside on bayside.example. */
  const publishTwoSites = (db: Awaited<ReturnType<typeof buildApp>>['db'], projectId: string) => {
    const base = measurementPlanV2Fixture()
    publishPlanV2(db, projectId, measurementPlanV2Fixture({
      targets: base.targets.map(target => ({ ...target, urlMatchers: [{ kind: 'host' as const, host: `${target.stableKey}.example` }] })),
    }), NOW.toISOString())
  }
  const connectProperty = (app: Awaited<ReturnType<typeof buildApp>>['app'], targetKey: string, apiKey: string) =>
    app.inject({ method: 'POST', url: '/projects/site/web-analytics/connect', payload: { provider: 'amplitude', targetKey, credentials: { apiKey, secretKey: SECRET_KEY } } })

  it('only recommends connecting when the host can store credentials', async () => {
    const { app, db, projectId } = await buildApp({ withoutStore: true })
    publishTwoSites(db, projectId)
    const read = '/projects/site/web-analytics/ai-referrals?provider=amplitude&targetKey=harbor'
    const sync = { method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } } as const
    for (const response of [await app.inject(sync), await app.inject(read)]) {
      expect(response.statusCode).toBe(400)
      expect(response.json().error).toMatchObject({
        code: 'INTEGRATION_NOT_CONNECTED',
        details: { reason: 'credential-storage-unavailable', remediation: 'Ask the operator to enable web analytics credential storage.' },
      })
    }
    const enabled = await buildApp()
    publishTwoSites(enabled.db, enabled.projectId)
    expect((await connectProperty(enabled.app, 'harbor', 'harbor-key')).statusCode).toBe(200)
    expect((await enabled.app.inject(sync)).statusCode).toBe(200)
    expect((await enabled.app.inject(read)).statusCode).toBe(200)
  })

  it('keeps each Property\'s own connection and history when another Property connects its account', async () => {
    const { app, db, store, projectId } = await buildApp()
    publishTwoSites(db, projectId)
    const rowsOf = (targetKey: string) => db.select().from(webAnalyticsAiReferrals)
      .where(and(eq(webAnalyticsAiReferrals.projectId, projectId), eq(webAnalyticsAiReferrals.targetKey, targetKey))).all()
    const syncHarbor = () => app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { provider: 'amplitude', targetKey: 'harbor', days: 3 } })
    expect((await syncHarbor()).json().error).toMatchObject({
      code: 'INTEGRATION_NOT_CONNECTED',
      details: { remediation: 'Run `canonry web-analytics connect site --provider amplitude --target-key harbor --credentials-file <path>`.' },
    })
    expect((await connectProperty(app, 'harbor', 'harbor-key')).statusCode).toBe(200)
    expect((await syncHarbor()).statusCode).toBe(200)
    expect(rowsOf('harbor')).toHaveLength(12)

    const bayside = await connectProperty(app, 'bayside', 'bayside-key')
    expect(bayside.json<WebAnalyticsConnectResponse>()).toMatchObject({ clearedStoredData: false, connection: { targetKey: 'bayside', dataFrom: null } })
    // Harbor keeps its connection and every stored count.
    expect(store.entries.map(entry => [entry.targetKey, entry.credentials.apiKey]).sort()).toEqual([['bayside', 'bayside-key'], ['harbor', 'harbor-key']])
    expect(rowsOf('harbor')).toHaveLength(12)

    const sync = (await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })).json<WebAnalyticsSyncResponse>()
    expect(sync.syncs.map(entry => entry.targetKey)).toEqual(['bayside', 'harbor'])
    expect(sync.syncs.map(entry => db.select().from(runs).where(eq(runs.id, entry.runId)).get()?.sourceId)).toEqual(['amplitude:bayside', 'amplitude:harbor'])
    expect([rowsOf('bayside').length, rowsOf('harbor').length]).toEqual([12, 12])
    const status = (await app.inject({ method: 'GET', url: '/projects/site/web-analytics/status' })).json<WebAnalyticsStatusResponse>()
    expect(status.connections.map(connection => [connection.targetKey, connection.dataFrom, connection.lastSync?.status])).toEqual([
      ['bayside', '2026-11-28', 'completed'],
      ['harbor', '2026-11-28', 'completed'],
    ])

    const harbor = (await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals?targetKey=harbor&startDate=2026-11-28&endDate=2026-11-30' })).json<WebAnalyticsAiReferralsResponse>()
    expect(harbor).toMatchObject({ targetKey: 'harbor', attribution: 'connection', unattributedAiReferrals: null, totals: { aiReferrals: 45, siteTotal: 3530 } })
    const unnamed = await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals' })
    expect(unnamed.statusCode).toBe(400)
    expect(unnamed.json<{ error: { message: string } }>().error.message).toBe('Project "site" has one Amplitude connection per Property (bayside, harbor). Pass targetKey.')

    // Disconnecting one Property leaves the other's connection and counts.
    const removed = await app.inject({ method: 'DELETE', url: '/projects/site/web-analytics/connections/amplitude?targetKey=bayside' })
    expect(removed.json()).toEqual({ provider: 'amplitude', targetKey: 'bayside', disconnected: true })
    expect(rowsOf('bayside')).toEqual([])
    expect(rowsOf('harbor')).toHaveLength(12)
    expect(store.entries.map(entry => entry.targetKey)).toEqual(['harbor'])
  })

  async function delayFirstVerification() {
    const amplitude = fakeAmplitude()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let first = true
    const fixture = await buildApp({
      fetchImpl: async (input, init) => {
        if (first) {
          first = false
          started.resolve()
          await release.promise
        }
        return amplitude.fetchImpl(input, init)
      },
    })
    return { ...fixture, started, release }
  }

  it('cannot replace a newer connection when an older verification finishes late', async () => {
    const { app, store, started, release } = await delayFirstVerification()
    const pending = connectAmplitude(app)
    await started.promise
    const saved = await connectAmplitude(app, { apiKey: 'replacement', secretKey: SECRET_KEY })
    release.resolve()
    expect(saved.statusCode).toBe(200)
    expect((await pending).json()).toMatchObject({ error: { code: 'CONFLICT', details: { reason: 'web-analytics-connection-changed' } } })
    expect(store.entries[0]?.credentials.apiKey).toBe('replacement')
    expect((await connectAmplitude(app)).statusCode).toBe(200)
  })

  it('keeps one account and event unique across mapping changes but resets that connection’s rows', async () => {
    const { app, db, projectId } = await buildApp()
    publishTwoSites(db, projectId)
    await connectProperty(app, 'harbor', API_KEY)
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    const remap = (targetKey: string, eventType?: string) => app.inject({
      method: 'POST', url: '/projects/site/web-analytics/connect',
      payload: { provider: 'amplitude', targetKey, credentials: { apiKey: API_KEY, secretKey: SECRET_KEY }, settings: { pageProperty: 'path', eventType } },
    })
    expect((await remap('bayside')).json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR', details: { reason: 'web-analytics-source-already-connected', targetKey: 'harbor' } },
    })
    expect((await remap('harbor')).json()).toMatchObject({ clearedStoredData: true, connection: { lastSync: null } })
    expect((await remap('bayside', 'Other Site Page Viewed')).statusCode).toBe(200)
  })

  it('allows only the first verified Property to save a shared source', async () => {
    const { app, db, projectId, store, started, release } = await delayFirstVerification()
    publishTwoSites(db, projectId)
    const pending = connectProperty(app, 'harbor', API_KEY)
    await started.promise
    const saved = await connectProperty(app, 'bayside', API_KEY)
    release.resolve()
    expect(saved.statusCode).toBe(200)
    expect((await pending).json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR', details: { reason: 'web-analytics-source-already-connected', targetKey: 'bayside' } },
    })
    expect(store.entries.map(entry => entry.targetKey)).toEqual(['bayside'])
    const sync = await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    expect(sync.json<WebAnalyticsSyncResponse>().syncs.map(item => [item.targetKey, item.aiReferralCount])).toEqual([['bayside', 45]])
    await app.inject({ method: 'DELETE', url: '/projects/site/web-analytics/connections/amplitude?targetKey=bayside' })
    expect((await connectProperty(app, 'harbor', API_KEY)).statusCode).toBe(200)
  })

  it('refuses a Property outside the measurement plan, and one data source connected under two keys', async () => {
    const { app, db, store, projectId } = await buildApp()
    for (const response of [
      await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals?targetKey=harbor' }),
      await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { provider: 'amplitude', targetKey: 'harbor' } }),
    ]) {
      expect(response.json().error).toMatchObject({
        code: 'INTEGRATION_NOT_CONNECTED',
        details: { reason: 'unknown-target', targetKey: 'harbor', remediation: 'Select a Property from the current measurement plan.' },
      })
    }
    const noPlan = await connectProperty(app, 'harbor', API_KEY)
    expect(noPlan.statusCode).toBe(400)
    expect(noPlan.json<{ error: { details: Record<string, unknown> } }>().error.details).toMatchObject({ reason: 'unknown-target', targetKey: 'harbor' })

    publishTwoSites(db, projectId)
    expect((await connectAmplitude(app)).statusCode).toBe(200)
    // The project-wide account again for one Property would count its traffic twice.
    const twice = await connectProperty(app, 'harbor', API_KEY)
    expect(twice.statusCode).toBe(400)
    expect(twice.json<{ error: { details: Record<string, unknown> } }>().error.details).toMatchObject({ reason: 'web-analytics-source-already-connected', targetKey: null })
    expect(store.entries.map(entry => entry.targetKey)).toEqual([undefined])
  })

  it('refuses a removed Property at save time and a superseded plan at sync completion', async () => {
    const amplitude = fakeAmplitude()
    let onResponse: (() => void) | undefined
    const { app, db, projectId, store } = await buildApp({
      fetchImpl: async (input, init) => {
        const result = await amplitude.fetchImpl(input, init)
        onResponse?.()
        onResponse = undefined
        return result
      },
    })
    publishTwoSites(db, projectId)
    const pointer = db.select().from(measurementPlans).get()!
    onResponse = () => db.delete(measurementPlans).where(eq(measurementPlans.projectId, projectId)).run()
    expect.soft((await connectProperty(app, 'harbor', API_KEY)).json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR', details: { reason: 'unknown-target', targetKey: 'harbor' } },
    })
    expect.soft(store.entries).toEqual([])
    db.insert(measurementPlans).values(pointer).run()
    expect((await connectProperty(app, 'harbor', API_KEY)).statusCode).toBe(200)

    const sync = () => app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { targetKey: 'harbor', days: 3 } })
    const previous = db.select().from(measurementPlanVersions).get()!
    const id = crypto.randomUUID()
    db.insert(measurementPlanVersions).values({ ...previous, id, revision: 2, checksum: 'd'.repeat(64) }).run()
    onResponse = () => db.update(measurementPlans).set({ activeVersionId: id }).where(eq(measurementPlans.projectId, projectId)).run()
    expect((await sync()).json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR', details: { reason: 'measurement-plan-changed', targetKey: 'harbor' } },
    })
    expect(db.select().from(webAnalyticsDailyTotals).all()).toEqual([])
    expect((await sync()).statusCode).toBe(200)
    expect(db.select().from(webAnalyticsDailyTotals).all()).toHaveLength(3)
  })

  it('keeps one path on two sites as two pages, and reads a shared connection per Property through its URL matchers', async () => {
    const days = ['2026-11-28', '2026-11-29', '2026-11-30']
    const shared = createFakeWebAnalyticsProvider({
      report: () => ({
        dailyTotals: days.map(date => ({ date, count: 100 })),
        rows: days.flatMap(date => [
          { date, signal: 'source' as const, source: 'chatgpt.com', landingPage: 'https://harbor.example/pricing', count: 3 },
          { date, signal: 'source' as const, source: 'chatgpt.com', landingPage: 'https://bayside.example/pricing', count: 2 },
          { date, signal: 'source' as const, source: 'chatgpt.com', landingPage: '(other)', count: 1 },
        ]),
        breakdownCapped: false,
      }),
    })
    const { app, db, projectId } = await buildApp({ providers: [shared.provider] })
    publishTwoSites(db, projectId)
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/connect', payload: { provider: FAKE_WEB_ANALYTICS_PROVIDER_ID, credentials: { token: 't' } } })
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    const read = async (query: string) => (await app.inject({ method: 'GET', url: `/projects/site/web-analytics/ai-referrals?startDate=2026-11-28&endDate=2026-11-30${query}` })).json<WebAnalyticsAiReferralsResponse>()

    const whole = await read('')
    expect(whole).toMatchObject({ targetKey: null, attribution: 'connection', totals: { aiReferrals: 18, siteTotal: 300 } })
    expect(whole.landingPages.map(page => [page.host, page.landingPage, page.count])).toEqual([
      ['harbor.example', '/pricing', 9],
      ['bayside.example', '/pricing', 6],
      [null, '(other)', 3],
    ])

    // The site total covers both Properties, so a Property's read carries none.
    const harbor = await read('&targetKey=harbor')
    expect(harbor).toMatchObject({ targetKey: 'harbor', attribution: 'url-matchers', unattributedAiReferrals: 3, measuredDays: 3, totals: { aiReferrals: 9, siteTotal: null, aiShare: null } })
    expect(harbor.landingPages.map(page => [page.host, page.landingPage, page.count])).toEqual([['harbor.example', '/pricing', 9]])
    expect(harbor.days.map(day => [day.aiReferrals, day.siteTotal])).toEqual([[3, null], [3, null], [3, null]])
    expect((await read('&targetKey=bayside')).totals.aiReferrals).toBe(6)

    const unknown = await app.inject({ method: 'GET', url: '/projects/site/web-analytics/ai-referrals?targetKey=elsewhere' })
    expect(unknown.statusCode).toBe(400)
    expect(unknown.json<{ error: { details: Record<string, unknown> } }>().error.details).toMatchObject({ reason: 'unknown-target' })
  })
})

describe('PostHog web analytics routes', () => {
  const date = '2026-11-30'
  const { fakePosthog, CONNECTION, SETUP_CONNECTION, ROTATED_KEY } = posthogFixture

  async function buildPostHogApp(fetchImpl: typeof fetch) {
    const fixture = await buildApp({ providers: [findWebAnalyticsProvider('posthog')!], fetchImpl })
    const connect = (credentials: Record<string, string>, host?: string, targetKey?: string) => fixture.app.inject({
      method: 'POST',
      url: '/projects/site/web-analytics/connect',
      payload: { provider: 'posthog', credentials, targetKey, settings: { ...CONNECTION.settings, host } },
    })
    return { ...fixture, connect }
  }

  it('attributes shared PostHog sessions by entry page and keeps the history after read-only reconnect', async () => {
    const remote = fakePosthog({ reportOverride: { results: [
      [date, 'other', '', '', '', 80],
      // Aggregated Endpoint rows for https://site.test?utm_source=chatgpt and a scoped landing page.
      [date, 'utm', 'chatgpt', 'site.test', '/', 9],
      [date, 'referrer', 'chatgpt.com', 'site.test', '/locations/bayside/menu', 7],
      [date, 'referrer', 'chatgpt.com', '', '', 4],
    ] } })
    let revoked = false
    const { app, db, projectId, store, connect } = await buildPostHogApp(async (input, init) => {
      if (revoked && new Headers(init?.headers).get('authorization') !== `Bearer ${ROTATED_KEY}`) {
        return new Response(null, { status: 403 })
      }
      return remote.fetchImpl(input, init)
    })
    const plan = measurementPlanV2Fixture()
    publishPlanV2(db, projectId, measurementPlanV2Fixture({
      identities: { projectBrand: { canonicalHost: 'site.test', ownedHosts: ['site.test'], names: ['Site'] } },
      targets: [
        { ...plan.targets[0]!, urlMatchers: [{ kind: 'exact', url: 'https://site.test/', pathCase: 'sensitive' }] },
        { ...plan.targets[1]!, urlMatchers: [{ kind: 'prefix', host: 'site.test', pathPrefix: '/locations/bayside', pathCase: 'sensitive' }] },
      ],
    }), NOW.toISOString())
    expect((await connect(SETUP_CONNECTION.credentials)).statusCode).toBe(200)
    expect(store.entries.map(entry => entry.credentials)).toEqual([CONNECTION.credentials])
    const sync = () => app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { provider: 'posthog', days: 1 } })
    expect((await sync()).json<WebAnalyticsSyncResponse>().syncs).toMatchObject([{ aiReferralCount: 20 }])

    const read = async (targetKey?: string) => {
      const response = await app.inject({
        method: 'GET',
        url: '/projects/site/web-analytics/ai-referrals',
        query: { provider: 'posthog', startDate: date, endDate: date, ...(targetKey ? { targetKey } : {}) },
      })
      expect(response.statusCode).toBe(200)
      return response.json<WebAnalyticsAiReferralsResponse>()
    }
    const shared = await read()
    expect(shared).toMatchObject({ countUnit: 'sessions', totals: { aiReferrals: 20, siteTotal: 100 } })
    expect(shared.landingPages.map(page => [page.host, page.landingPage, page.count])).toEqual([
      ['site.test', '/', 9], ['site.test', '/locations/bayside/menu', 7], [null, '(not set)', 4],
    ])
    for (const [targetKey, landingPage, count] of [['harbor', '/', 9], ['bayside', '/locations/bayside/menu', 7]] as const) {
      expect(await read(targetKey)).toMatchObject({
        targetKey, attribution: 'url-matchers', unattributedAiReferrals: 4,
        totals: { aiReferrals: count, siteTotal: null, aiShare: null },
        landingPages: [{ host: 'site.test', landingPage, count }],
      })
    }

    revoked = true
    const reconnected = await connect({ apiKey: ROTATED_KEY })
    expect(reconnected.statusCode).toBe(200)
    expect(reconnected.json<WebAnalyticsConnectResponse>()).toMatchObject({
      clearedStoredData: false, connection: { lastSync: { status: RunStatuses.completed } },
    })
    expect(store.entries.map(entry => entry.credentials)).toEqual([{ apiKey: ROTATED_KEY }])
    expect((await read()).landingPages).toEqual(shared.landingPages)
    expect((await sync()).json<WebAnalyticsSyncResponse>().syncs).toMatchObject([{ aiReferralCount: 20 }])
  })

  it('refuses overlapping PostHog host scopes and accepts disjoint exact hosts in the same project', async () => {
    const remotes = ['site.test', 'www.site.test'].map(host => fakePosthog({ existing: true, host, reportOverride: { results: [] } }))
    const { db, projectId, connect, store } = await buildPostHogApp(async (input, init) => {
      const remote = remotes.find(fake => String(input).includes(`/${fake.savedEndpoint()!.name}/`))
      if (!remote) throw new Error('Unexpected PostHog Endpoint')
      return remote.fetchImpl(input, init)
    })
    publishPlanV2(db, projectId, measurementPlanV2Fixture(), NOW.toISOString())
    const { credentials } = CONNECTION
    expect((await connect(credentials, 'site.test', 'harbor')).statusCode).toBe(200)
    for (const host of [undefined, 'site.test']) {
      const overlap = await connect(credentials, host, 'bayside')
      expect(overlap.statusCode).toBe(400)
      expect(overlap.json()).toMatchObject({
        error: { code: 'VALIDATION_ERROR', details: { reason: 'web-analytics-source-already-connected', provider: 'posthog', targetKey: 'harbor' } },
      })
    }
    expect((await connect(credentials, 'www.site.test', 'bayside')).statusCode).toBe(200)
    expect(store.entries.map(entry => [entry.targetKey, entry.settings.host])).toEqual([
      ['harbor', 'site.test'], ['bayside', 'www.site.test'],
    ])
  })
})

describe('web analytics disconnect and status', () => {
  it('reports the connection without secrets, then removes the credential and the stored counts', async () => {
    const { app, db, store, projectId } = await buildApp()
    await connectAmplitude(app, { apiKey: API_KEY, secretKey: SECRET_KEY }, { region: 'EU' })
    await app.inject({ method: 'POST', url: '/projects/site/web-analytics/sync', payload: { days: 3 } })
    const status = await app.inject({ method: 'GET', url: '/projects/site/web-analytics/status' })
    expect(status.body).not.toContain(SECRET_KEY)
    expect(status.body).not.toContain(API_KEY)
    expect(status.json<{ connections: Array<{ settings: Record<string, string>; dataFrom: string | null; dataThrough: string | null }> }>().connections).toEqual([
      expect.objectContaining({ settings: expect.objectContaining({ region: 'eu' }), dataFrom: '2026-11-28', dataThrough: '2026-11-30' }),
    ])

    const response = await app.inject({ method: 'DELETE', url: '/projects/site/web-analytics/connections/amplitude' })
    expect(response.json()).toEqual({ provider: 'amplitude', targetKey: null, disconnected: true })
    expect(store.entries).toEqual([])
    expect(db.select().from(webAnalyticsDailyTotals).where(eq(webAnalyticsDailyTotals.projectId, projectId)).all()).toEqual([])
    expect(db.select().from(webAnalyticsAiReferrals).where(eq(webAnalyticsAiReferrals.projectId, projectId)).all()).toEqual([])
    const again = await app.inject({ method: 'DELETE', url: '/projects/site/web-analytics/connections/amplitude' })
    expect(again.json()).toEqual({ provider: 'amplitude', targetKey: null, disconnected: false })
  })
})
