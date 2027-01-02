import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import crypto from 'node:crypto'
import Fastify from 'fastify'
import { and, eq } from 'drizzle-orm'
import { useSharedRouteFixture } from './route-fixture.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, auditLog, createClient, integrationSchedules, projects, schedules, trafficSources } from '@canonry/canonry-db'
import { SchedulableRunKinds, TrafficSourceStatuses, TrafficSourceTypes, type SchedulableRunKind } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'

interface Harness {
  app: ReturnType<typeof Fastify>
  db: ReturnType<typeof createClient>
  projectId: string
  trafficSourceId: string
  otherProjectId: string
  otherTrafficSourceId: string
}

async function buildHarness(onScheduleUpdated?: (action: 'upsert' | 'delete', projectId: string, kind: SchedulableRunKind) => void, authenticate = false): Promise<Harness> {
  const db = createTestDatabase()

  const now = new Date().toISOString()
  const projectId = crypto.randomUUID()
  const otherProjectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId,
    name: 'site-a',
    displayName: 'Site A',
    canonicalDomain: 'site-a.example.com',
    ownedDomains: [],
    country: 'US',
    language: 'en',
    tags: [],
    labels: {},
    providers: [],
    locations: [],
    defaultLocation: null,
    autoExtractBacklinks: false,
    configSource: 'api',
    configRevision: 1,
    createdAt: now,
    updatedAt: now,
  }).run()
  db.insert(projects).values({
    id: otherProjectId,
    name: 'site-b',
    displayName: 'Site B',
    canonicalDomain: 'site-b.example.com',
    ownedDomains: [],
    country: 'US',
    language: 'en',
    tags: [],
    labels: {},
    providers: [],
    locations: [],
    defaultLocation: null,
    autoExtractBacklinks: false,
    configSource: 'api',
    configRevision: 1,
    createdAt: now,
    updatedAt: now,
  }).run()

  const trafficSourceId = crypto.randomUUID()
  const otherTrafficSourceId = crypto.randomUUID()
  db.insert(trafficSources).values({
    id: trafficSourceId,
    projectId,
    sourceType: TrafficSourceTypes['cloud-run'],
    displayName: 'Site A Cloud Run',
    status: TrafficSourceStatuses.connected,
    lastSyncedAt: null,
    lastCursor: null,
    lastError: null,
    lastEventIds: null,
    archivedAt: null,
    configJson: {},
    createdAt: now,
    updatedAt: now,
  }).run()
  db.insert(trafficSources).values({
    id: otherTrafficSourceId,
    projectId: otherProjectId,
    sourceType: TrafficSourceTypes['cloud-run'],
    displayName: 'Site B Cloud Run',
    status: TrafficSourceStatuses.connected,
    lastSyncedAt: null,
    lastCursor: null,
    lastError: null,
    lastEventIds: null,
    archivedAt: null,
    configJson: {},
    createdAt: now,
    updatedAt: now,
  }).run()

  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: !authenticate, onScheduleUpdated })
  await app.ready()

  return { app, db, projectId, trafficSourceId, otherProjectId, otherTrafficSourceId }
}

async function teardown(harness: Harness) {
  try { await harness.app.close() } finally { harness.db.$client.close() }
}

describe('schedule per-kind invariants', () => {
  let harness: Harness
  beforeAll(async () => { harness = await buildHarness() })
  useSharedRouteFixture(() => harness)

  it('lists schedules with a successful empty result and keeps projects isolated', async () => {
    const emptyRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/projects/site-a/schedules',
    })
    expect(emptyRes.statusCode).toBe(200)
    expect(JSON.parse(emptyRes.payload)).toEqual([])

    const answerVisibility = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'answer-visibility', preset: 'daily' },
    })
    expect(answerVisibility.statusCode).toBe(201)
    const dataRefresh = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'data-refresh', preset: 'daily' },
    })
    expect(dataRefresh.statusCode).toBe(201)
    const foreign = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-b/schedule',
      payload: { kind: 'gbp-sync', preset: 'daily' },
    })
    expect(foreign.statusCode).toBe(201)

    // A newer server may have left a kind that this release's MCP schema rejects.
    const now = new Date().toISOString()
    harness.db.insert(schedules).values({
      id: 'future', projectId: harness.projectId, kind: 'future-sync', enabled: false,
      cronExpr: '0 4 * * *', createdAt: now, updatedAt: now,
    }).run()

    const listRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/projects/site-a/schedules',
    })
    expect(listRes.statusCode).toBe(200)
    expect(JSON.parse(listRes.payload).map((schedule: { kind: string }) => schedule.kind)).toEqual([
      'answer-visibility',
      'data-refresh',
    ])
  })

  it('shows independent timers only to clients that opt in to the expanded schedule list', async () => {
    const url = '/api/v1/projects/site-a/schedule'
    for (const kind of ['gbp-sync', 'ads-sync', 'ga-sync', 'gsc-sync', 'social-stats-sync']) {
      const saved = await harness.app.inject({
        method: 'PUT', url, payload: { kind, preset: 'daily', enabled: kind !== SchedulableRunKinds['ga-sync'] },
      })
      expect(saved.statusCode).toBe(201)
    }
    const list = (headers: Record<string, string>) => harness.app.inject({ method: 'GET', url: `${url}s`, headers })
    const stdio = {
      'user-agent': 'canonry-mcp',
      'x-canonry-surface': 'mcp-stdio',
      'x-canonry-mcp-tool': 'canonry_schedules_list',
    }
    // Rolled-back servers read this table directly without capability negotiation.
    expect(harness.db.select().from(schedules).all().map(row => row.kind).sort()).toEqual(['ads-sync', 'gbp-sync'])
    const supported = [{ kind: 'ads-sync' }, { kind: 'gbp-sync' }]
    const all = [{ kind: 'ads-sync' }, { kind: 'ga-sync', enabled: false }, { kind: 'gbp-sync' }, { kind: 'gsc-sync', enabled: true }]
    const clients: Record<string, string>[] = [
      {}, stdio,
      { 'user-agent': 'canonry-cli/7.172.0', 'x-canonry-surface': 'cli' },
      { 'user-agent': 'canonry-mcp/7.172.0', 'x-canonry-surface': 'mcp-http' },
    ]
    for (const headers of clients) {
      const legacy = await list(headers)
      expect(legacy.statusCode).toBe(200)
      expect(legacy.json()).toMatchObject(supported)
      expect(String(legacy.headers.vary).toLowerCase().split(/, */)).toContain('x-canonry-integration-schedules')
      expect((await list({ ...headers, 'x-canonry-integration-schedules': 'true' })).json()).toMatchObject(all)
    }
    expect((await list({ 'x-canonry-integration-schedules': 'false' })).json()).toMatchObject(supported)
    // An adapter from 7.200.0 on opts in without knowing kinds added later.
    expect((await list({ 'x-canonry-integration-schedules': 'true', 'x-canonry-schedule-kinds': 'ga-sync,social-stats-sync' })).json())
      .toMatchObject([...all, { kind: 'social-stats-sync' }])
  })

  it('round-trips a dedicated timer while keeping older schedulers from picking it up', async () => {
    const url = '/api/v1/projects/site-a/schedule'
    const kind = 'gsc-sync'
    const write = (enabled: boolean, expectedUpdatedAt: string | null) => harness.app.inject({
      method: 'PUT', url, payload: { kind, enabled, expectedUpdatedAt, preset: 'daily' },
    })
    const stored = () => harness.db.select().from(integrationSchedules).where(eq(integrationSchedules.kind, kind)).get()!
    const created = await write(true, null)
    expect(created.statusCode).toBe(201)
    expect(created.json()).toMatchObject({ kind, enabled: true, nextRunAt: expect.any(String) })
    expect(stored()).toMatchObject({ enabled: false, integrationEnabled: true, enabledAt: created.json().updatedAt })

    const edited = await write(true, created.json().updatedAt)
    expect(edited.statusCode).toBe(200)
    expect(stored().enabledAt).toBe(created.json().updatedAt)
    const paused = await write(false, edited.json().updatedAt)
    expect(paused.json()).toMatchObject({ kind, enabled: false, nextRunAt: null })
    expect(stored()).toMatchObject({ enabled: false, integrationEnabled: false, enabledAt: null })
    const resumed = await write(true, paused.json().updatedAt)
    expect(resumed.statusCode).toBe(200)
    expect(stored().enabledAt).toBe(resumed.json().updatedAt)

    const listed = await harness.app.inject({
      method: 'GET', url: '/api/v1/projects/site-a/schedules', headers: { 'x-canonry-integration-schedules': 'true' },
    })
    expect(listed.json()).toEqual([resumed.json()])
    const invalid = await harness.app.inject({ method: 'PUT', url, payload: { kind, preset: 'daily', providers: ['openai'] } })
    expect(invalid.statusCode).toBe(400)
    const remediation = 'Send the schedule without providers. From the CLI: leave out `--provider`.'
    expect(invalid.json().error).toEqual({
      code: 'VALIDATION_ERROR',
      message: `"providers" is not valid for kind "gsc-sync". ${remediation}`,
      details: { reason: 'providers-not-applicable', kind, remediation },
    })
    // The same save without providers is accepted.
    const control = await harness.app.inject({ method: 'PUT', url, payload: { kind, preset: 'daily', enabled: true } })
    expect(control.statusCode, control.body).toBe(200)
  })

  it('preserves the singular schedule 404 contract when the collection is empty', async () => {
    const res = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/projects/site-a/schedule',
    })
    expect(res.statusCode).toBe(404)
  })

  it('returns the final version persisted by the scheduler callback', async () => {
    const callbackDb: { current?: Harness['db'] } = {}
    const schedulerUpdatedAt = '2099-01-01T00:00:00.000Z'
    const nextRunAt = '2099-01-02T06:00:00.000Z'
    const harness = await buildHarness((action, projectId, kind) => {
      if (action !== 'upsert') return
      callbackDb.current!.update(schedules).set({ updatedAt: schedulerUpdatedAt, nextRunAt })
        .where(and(eq(schedules.projectId, projectId), eq(schedules.kind, kind))).run()
    })
    onTestFinished(() => teardown(harness))
    callbackDb.current = harness.db

    const response = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { preset: 'daily', expectedUpdatedAt: null },
    })

    expect(response.statusCode).toBe(201)
    expect(response.json()).toMatchObject({ updatedAt: schedulerUpdatedAt, nextRunAt })
  })

  it('atomically rejects interleaved writes and deletes from stale schedule versions', async () => {
    const createdResponse = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { preset: 'daily', expectedUpdatedAt: null },
    })
    expect(createdResponse.statusCode).toBe(201)
    const created = createdResponse.json() as { updatedAt: string }

    const duplicateCreate = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { preset: 'daily@7', expectedUpdatedAt: null },
    })
    expect(duplicateCreate.statusCode).toBe(409)
    expect(duplicateCreate.json()).toMatchObject({
      error: {
        code: 'SCHEDULE_VERSION_CONFLICT',
        details: { expectedUpdatedAt: null, actualUpdatedAt: created.updatedAt },
      },
    })

    const contenders = await Promise.all([
      harness.app.inject({
        method: 'PUT',
        url: '/api/v1/projects/site-a/schedule',
        payload: { preset: 'daily@8', expectedUpdatedAt: created.updatedAt },
      }),
      harness.app.inject({
        method: 'PUT',
        url: '/api/v1/projects/site-a/schedule',
        payload: { preset: 'daily@9', expectedUpdatedAt: created.updatedAt },
      }),
    ])
    expect(contenders.map(response => response.statusCode).sort()).toEqual([200, 409])
    const winnerResponse = contenders.find(response => response.statusCode === 200)!
    const loserResponse = contenders.find(response => response.statusCode === 409)!
    const winner = winnerResponse.json() as { preset: string; updatedAt: string }
    expect(winner.updatedAt).not.toBe(created.updatedAt)
    expect(loserResponse.json()).toMatchObject({
      error: {
        code: 'SCHEDULE_VERSION_CONFLICT',
        details: { expectedUpdatedAt: created.updatedAt, actualUpdatedAt: winner.updatedAt },
      },
    })

    const staleDelete = await harness.app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/site-a/schedule?expectedUpdatedAt=${encodeURIComponent(created.updatedAt)}`,
    })
    expect(staleDelete.statusCode).toBe(409)
    expect(staleDelete.json()).toMatchObject({ error: { code: 'SCHEDULE_VERSION_CONFLICT' } })

    const stillPresent = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/projects/site-a/schedule',
    })
    expect(stillPresent.statusCode).toBe(200)
    expect(stillPresent.json()).toMatchObject({ preset: winner.preset, updatedAt: winner.updatedAt })

    const currentDelete = await harness.app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/site-a/schedule?expectedUpdatedAt=${encodeURIComponent(winner.updatedAt)}`,
    })
    expect(currentDelete.statusCode).toBe(204)

    const staleRecreate = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { preset: 'daily@10', expectedUpdatedAt: winner.updatedAt },
    })
    expect(staleRecreate.statusCode).toBe(409)
    expect(staleRecreate.json()).toMatchObject({
      error: {
        code: 'SCHEDULE_VERSION_CONFLICT',
        details: { expectedUpdatedAt: winner.updatedAt, actualUpdatedAt: null },
      },
    })
  })

  it('rejects PUT /schedule with kind=traffic-sync and no sourceId', async () => {
    const res = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'traffic-sync', preset: 'daily' },
    })
    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.payload)
    expect(body.error.code).toBe('VALIDATION_ERROR')
    expect(body.error.message).toMatch(/sourceId.*traffic-sync/)
  })

  it('accepts a well-formed data-refresh schedule (no sourceId) and round-trips via GET / DELETE', async () => {
    const putRes = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'data-refresh', preset: 'daily' },
    })
    expect(putRes.statusCode).toBe(201)
    const created = JSON.parse(putRes.payload)
    expect(created.kind).toBe('data-refresh')
    expect(created.sourceId ?? null).toBeNull()
    expect(created.providers).toEqual([])

    const getRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/projects/site-a/schedule?kind=data-refresh',
    })
    expect(getRes.statusCode).toBe(200)
    expect(JSON.parse(getRes.payload).id).toBe(created.id)

    const delRes = await harness.app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/site-a/schedule?kind=data-refresh',
    })
    expect(delRes.statusCode).toBe(204)
  })

  it('rejects PUT /schedule with kind=data-refresh and sourceId set', async () => {
    const res = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'data-refresh', preset: 'daily', sourceId: harness.trafficSourceId },
    })
    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.payload)
    expect(body.error.code).toBe('VALIDATION_ERROR')
    expect(body.error.message).toMatch(/sourceId.*traffic-sync/)
  })

  it('rejects PUT /schedule with sourceId when kind is answer-visibility', async () => {
    const res = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'answer-visibility', preset: 'daily', sourceId: harness.trafficSourceId },
    })
    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.payload)
    expect(body.error.code).toBe('VALIDATION_ERROR')
    expect(body.error.message).toMatch(/sourceId.*traffic-sync/)
  })

  it('rejects PUT /schedule when sourceId belongs to a different project', async () => {
    const res = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: {
        kind: 'traffic-sync',
        preset: 'daily',
        sourceId: harness.otherTrafficSourceId,
      },
    })
    expect(res.statusCode).toBe(404)
    const body = JSON.parse(res.payload)
    expect(body.error.code).toBe('NOT_FOUND')
  })

  it('accepts a well-formed traffic-sync schedule and round-trips via GET / DELETE', async () => {
    const putRes = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'traffic-sync', preset: 'daily', sourceId: harness.trafficSourceId },
    })
    expect(putRes.statusCode).toBe(201)
    const created = JSON.parse(putRes.payload)
    expect(created.kind).toBe('traffic-sync')
    expect(created.sourceId).toBe(harness.trafficSourceId)
    expect(created.providers).toEqual([])

    const logSourceId = crypto.randomUUID()
    const now = new Date().toISOString()
    harness.db.insert(trafficSources).values({
      id: logSourceId,
      projectId: harness.projectId,
      sourceType: TrafficSourceTypes['generic-log'],
      displayName: 'Access log import',
      status: TrafficSourceStatuses.paused,
      createdAt: now,
      updatedAt: now,
    }).run()
    const refused = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'traffic-sync', preset: 'daily', sourceId: logSourceId },
    })
    expect(refused.statusCode, refused.payload).toBe(400)
    expect(refused.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { reason: 'traffic-log-source-not-pulled' },
    })

    const getRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/projects/site-a/schedule?kind=traffic-sync',
    })
    expect(getRes.statusCode).toBe(200)
    expect(getRes.json()).toEqual(created)

    // The default GET (no kind) must NOT see the traffic-sync schedule.
    const defaultGetRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/projects/site-a/schedule',
    })
    expect(defaultGetRes.statusCode).toBe(404)

    const delRes = await harness.app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/site-a/schedule?kind=traffic-sync',
    })
    expect(delRes.statusCode).toBe(204)
  })

  it('accepts a well-formed gbp-sync schedule (no sourceId) and round-trips via GET', async () => {
    const putRes = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'gbp-sync', preset: 'daily' },
    })
    expect(putRes.statusCode).toBe(201)
    const created = JSON.parse(putRes.payload)
    expect(created.kind).toBe('gbp-sync')
    // GBP schedules operate on the project's selected locations — no source.
    expect(created.sourceId).toBeNull()
    expect(created.providers).toEqual([])

    const getRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/projects/site-a/schedule?kind=gbp-sync',
    })
    expect(getRes.statusCode).toBe(200)
    expect(JSON.parse(getRes.payload).id).toBe(created.id)

    // The default GET (no kind) must NOT see the gbp-sync schedule.
    const defaultGetRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/projects/site-a/schedule',
    })
    expect(defaultGetRes.statusCode).toBe(404)
  })

  it('rejects PUT /schedule with kind=gbp-sync and a sourceId', async () => {
    const res = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'gbp-sync', preset: 'daily', sourceId: harness.trafficSourceId },
    })
    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.payload)
    expect(body.error.code).toBe('VALIDATION_ERROR')
    expect(body.error.message).toMatch(/sourceId.*traffic-sync/)
  })

  it('accepts a well-formed backlinks-sync schedule (no sourceId, no providers) and round-trips via GET / DELETE', async () => {
    const putRes = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'backlinks-sync', preset: 'weekly' },
    })
    expect(putRes.statusCode).toBe(201)
    const created = JSON.parse(putRes.payload)
    expect(created.kind).toBe('backlinks-sync')
    expect(created.sourceId ?? null).toBeNull()
    expect(created.providers).toEqual([])

    const getRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/projects/site-a/schedule?kind=backlinks-sync',
    })
    expect(getRes.statusCode).toBe(200)
    expect(JSON.parse(getRes.payload).id).toBe(created.id)

    const delRes = await harness.app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/site-a/schedule?kind=backlinks-sync',
    })
    expect(delRes.statusCode).toBe(204)
  })

  it('rejects PUT /schedule with kind=backlinks-sync and a sourceId', async () => {
    const res = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'backlinks-sync', preset: 'weekly', sourceId: harness.trafficSourceId },
    })
    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.payload)
    expect(body.error.code).toBe('VALIDATION_ERROR')
    expect(body.error.message).toMatch(/sourceId.*traffic-sync/)
  })

  it.each([
    ['traffic-sync', { preset: 'daily' }, 201],
    ['backlinks-sync', { preset: 'weekly' }, 201],
    ['site-audit', { recurrence: { everyDays: 7, startDate: '2030-01-03', time: '07:00' } }, 201],
    // A paused seo-sync needs only ordinary write access, so the control saves without spend authority.
    ['seo-sync', { cron: '0 7 2 * *', enabled: false }, 201],
    ['gsc-sync', { preset: 'daily' }, 201],
  ] as const)('refuses providers on a %s schedule with the same cause and next step', async (kind, timing, accepted) => {
    const payload = { kind, ...timing, ...(kind === 'traffic-sync' ? { sourceId: harness.trafficSourceId } : {}) }
    const url = '/api/v1/projects/site-a/schedule'
    const refused = await harness.app.inject({ method: 'PUT', url, payload: { ...payload, providers: ['gemini'] } })
    expect(refused.statusCode).toBe(400)
    const remediation = 'Send the schedule without providers. From the CLI: leave out `--provider`.'
    expect(refused.json().error).toEqual({
      code: 'VALIDATION_ERROR',
      message: `"providers" is not valid for kind "${kind}". ${remediation}`,
      details: { reason: 'providers-not-applicable', kind, remediation },
    })
    // The same save without providers is accepted.
    const control = await harness.app.inject({ method: 'PUT', url, payload })
    expect(control.statusCode, control.body).toBe(accepted)
  })
})

describe('crons the scheduler cannot run', () => {
  let harness: Harness
  let registered: SchedulableRunKind[]
  beforeAll(async () => {
    harness = await buildHarness((_action, _projectId, kind) => { registered.push(kind) })
  })
  useSharedRouteFixture(() => harness)
  beforeEach(() => { registered = [] })

  const matchStep = 'Change a field so some time matches: the scheduler runs a cron only on days that match both its day of month and its day of week, and only at times that exist in its timezone.'
  const formatStep = 'Separate its five fields with single spaces, and write each as `*`, a number, a range (`1-5`) or a list (`1,15`), with a step only after `*` or a range (`*/15`), on dates that exist.'

  // `validateCron` reads each field with parseInt, so all three were saved.
  // node-cron never matches the first two, so the scheduler threw after the
  // save and on the next server start; it cannot read the third, which never ran.
  it.each([
    {
      cron: '0 0 1-7 * 1#5', timezone: 'UTC',
      // The first Monday: the scheduler matches day of month and day of week together.
      allowedCron: '0 0 1-7 * 1', allowedTimezone: 'UTC',
      message: `Cron \`0 0 1-7 * 1#5\` never runs in UTC: no time matches all of its fields. ${matchStep}`,
      details: { reason: 'cron-never-runs', cron: '0 0 1-7 * 1#5', timezone: 'UTC', remediation: matchStep },
    },
    {
      // 02:30 on the second Sunday of March falls in New York's daylight saving gap.
      cron: '30 2 8-14 3 0', timezone: 'America/New_York',
      allowedCron: '30 2 8-14 3 0', allowedTimezone: 'UTC',
      message: `Cron \`30 2 8-14 3 0\` never runs in America/New_York: no time matches all of its fields. ${matchStep}`,
      details: { reason: 'cron-never-runs', cron: '30 2 8-14 3 0', timezone: 'America/New_York', remediation: matchStep },
    },
    {
      cron: '5/15 * * * *', timezone: 'UTC',
      allowedCron: '*/15 * * * *', allowedTimezone: 'UTC',
      message: `The scheduler cannot read the minute field \`5/15\` in cron \`5/15 * * * *\`. ${formatStep}`,
      details: { reason: 'cron-unreadable', cron: '5/15 * * * *', field: 'minute', value: '5/15', remediation: formatStep },
    },
  ])('refuses $cron in $timezone before saving it, and saves $allowedCron in $allowedTimezone', async ({ cron, timezone, allowedCron, allowedTimezone, message, details }) => {
    for (const [method, suffix] of [['POST', '/preview'], ['PUT', '']] as const) {
      const refused = await harness.app.inject({ method, url: `/api/v1/projects/site-a/schedule${suffix}`, payload: { cron, timezone } })
      expect(refused.statusCode, refused.body).toBe(400)
      expect(refused.json()).toEqual({ error: { code: 'VALIDATION_ERROR', message, details } })
    }
    expect(harness.db.select().from(schedules).all()).toEqual([])
    expect(harness.db.select().from(auditLog).all()).toEqual([])
    expect(registered).toEqual([])

    const saved = await harness.app.inject({ method: 'PUT', url: '/api/v1/projects/site-a/schedule', payload: { cron: allowedCron, timezone: allowedTimezone } })
    expect(saved.statusCode, saved.body).toBe(201)
    expect(saved.json()).toMatchObject({ cronExpr: allowedCron, timezone: allowedTimezone, enabled: true })
    expect(registered).toEqual(['answer-visibility'])
  })
})

describe('site-audit schedule checks', () => {
  let harness: Harness
  beforeAll(async () => { harness = await buildHarness() })
  useSharedRouteFixture(() => harness)

  const put = (payload: Record<string, unknown>) => harness.app.inject({ method: 'PUT', url: '/api/v1/projects/site-a/schedule', payload })
  const get = async () => JSON.parse((await harness.app.inject({ method: 'GET', url: '/api/v1/projects/site-a/schedule?kind=site-audit' })).payload)
  const weekly = { kind: 'site-audit', recurrence: { everyDays: 7, startDate: '2030-01-03', time: '07:00' } }

  it('reads the defaults for a scan schedule saved without checks, and null for other kinds', async () => {
    expect((await put(weekly)).statusCode).toBe(201)
    expect((await get()).siteAudit).toEqual({ checkDeadLinks: false, includeGeo: false, includeAgentSkills: true })
    const refresh = await put({ kind: 'data-refresh', preset: 'daily' })
    expect(JSON.parse(refresh.payload).siteAudit).toBeNull()
  })

  it('stores deep checks, fills unset ones with defaults, and keeps them through a move, a pause and a resume', async () => {
    const created = await put({ ...weekly, siteAudit: { checkDeadLinks: true, includeGeo: true } })
    expect(created.statusCode).toBe(201)
    const deep = { checkDeadLinks: true, includeGeo: true, includeAgentSkills: true }
    expect(JSON.parse(created.payload).siteAudit).toEqual(deep)
    // Clients that only move, pause or resume the schedule send no checks.
    expect((await put({ ...weekly, recurrence: { everyDays: 7, startDate: '2030-01-04', time: '08:00' } })).statusCode).toBe(200)
    expect((await put({ ...weekly, enabled: false })).statusCode).toBe(200)
    expect((await put({ ...weekly, enabled: true })).statusCode).toBe(200)
    expect((await get()).siteAudit).toEqual(deep)
    const row = harness.db.select().from(schedules).where(and(eq(schedules.projectId, harness.projectId), eq(schedules.kind, 'site-audit'))).get()
    expect(row?.siteAuditChecks).toEqual(deep)
  })

  it('replaces the whole set when checks are sent, and resets to the defaults on null', async () => {
    await put({ ...weekly, siteAudit: { checkDeadLinks: true, includeGeo: true, includeAgentSkills: false } })
    await put({ ...weekly, siteAudit: { includeGeo: true } })
    expect((await get()).siteAudit).toEqual({ checkDeadLinks: false, includeGeo: true, includeAgentSkills: true })
    await put({ ...weekly, siteAudit: null })
    expect((await get()).siteAudit).toEqual({ checkDeadLinks: false, includeGeo: false, includeAgentSkills: true })
    // The audit log records the checks each save ends up with, so the reset shows.
    const logged = harness.db.select().from(auditLog).where(eq(auditLog.entityType, 'schedule')).all()
      .map((row) => (typeof row.diff === 'string' ? JSON.parse(row.diff) : row.diff) as { siteAudit?: unknown })
    expect(logged.at(-1)?.siteAudit).toEqual({ checkDeadLinks: false, includeGeo: false, includeAgentSkills: true })
    expect(logged[0]?.siteAudit).toEqual({ checkDeadLinks: true, includeGeo: true, includeAgentSkills: false })
  })

  it('rejects checks on another kind, and unknown check names', async () => {
    const wrongKind = await put({ kind: 'data-refresh', preset: 'daily', siteAudit: { checkDeadLinks: true } })
    expect(wrongKind.statusCode).toBe(400)
    expect(JSON.parse(wrongKind.payload).error.message).toMatch(/siteAudit.*only valid.*site-audit/)
    const unknown = await put({ ...weekly, siteAudit: { checkEverything: true } })
    expect(unknown.statusCode).toBe(400)
  })
})

describe('apply preserves traffic-sync schedules', () => {
  let harness: Harness
  beforeAll(async () => { harness = await buildHarness() })
  useSharedRouteFixture(() => harness)

  async function seedBothSchedules() {
    // 1. Create the answer-visibility schedule via the public route.
    const av = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'answer-visibility', preset: 'daily' },
    })
    expect(av.statusCode).toBe(201)

    // 2. Create the traffic-sync schedule.
    const ts = await harness.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/site-a/schedule',
      payload: { kind: 'traffic-sync', cron: '*/15 * * * *', sourceId: harness.trafficSourceId },
    })
    expect(ts.statusCode).toBe(201)

    return { trafficSyncId: JSON.parse(ts.payload).id as string }
  }

  it('apply with no spec.schedule keeps the traffic-sync row intact', async () => {
    const { trafficSyncId } = await seedBothSchedules()

    const applyRes = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/apply',
      payload: {
        apiVersion: 'canonry/v1',
        kind: 'Project',
        metadata: { name: 'site-a' },
        spec: {
          displayName: 'Site A',
          canonicalDomain: 'site-a.example.com',
          country: 'US',
          language: 'en',
          queries: ['aeo tools'],
        },
      },
    })
    expect(applyRes.statusCode).toBe(200)

    const remaining = harness.db.select().from(schedules).where(eq(schedules.projectId, harness.projectId)).all()
    expect(remaining).toHaveLength(1)
    expect(remaining[0]!.id).toBe(trafficSyncId)
    expect(remaining[0]!.kind).toBe(SchedulableRunKinds['traffic-sync'])
    expect(remaining[0]!.preset).toBeNull()
    expect(remaining[0]!.cronExpr).toBe('*/15 * * * *')
    expect(remaining[0]!.sourceId).toBe(harness.trafficSourceId)
  })

  it('apply with spec.schedule updates only the answer-visibility row', async () => {
    await seedBothSchedules()

    const applyRes = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/apply',
      payload: {
        apiVersion: 'canonry/v1',
        kind: 'Project',
        metadata: { name: 'site-a' },
        spec: {
          displayName: 'Site A',
          canonicalDomain: 'site-a.example.com',
          country: 'US',
          language: 'en',
          queries: ['aeo tools'],
          schedule: { preset: 'weekly' },
        },
      },
    })
    expect(applyRes.statusCode).toBe(200)

    const trafficRow = harness.db
      .select()
      .from(schedules)
      .where(and(eq(schedules.projectId, harness.projectId), eq(schedules.kind, SchedulableRunKinds['traffic-sync'])))
      .get()
    expect(trafficRow).toBeTruthy()
    expect(trafficRow!.preset).toBeNull()
    expect(trafficRow!.cronExpr).toBe('*/15 * * * *')
    expect(trafficRow!.sourceId).toBe(harness.trafficSourceId)

    const avRow = harness.db
      .select()
      .from(schedules)
      .where(and(eq(schedules.projectId, harness.projectId), eq(schedules.kind, SchedulableRunKinds['answer-visibility'])))
      .get()
    expect(avRow).toBeTruthy()
    expect(avRow!.preset).toBe('weekly')
  })
})


describe('native calendar schedule persistence', () => {
  let harness: Harness
  const recurrence = { everyDays: 14, startDate: '2026-09-23', time: '00:00' }
  beforeAll(async () => { harness = await buildHarness() })
  useSharedRouteFixture(() => harness)
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-09T18:00:00Z'))
  })
  afterEach(() => { vi.useRealTimers() })

  it.each([
    { timing: { preset: 'daily@9', timezone: 'America/New_York' }, cronExpr: '0 9 * * *', nextRunAt: '2026-09-10T13:00:00.000Z' },
    { timing: { cron: '0 9 * * 1-5', timezone: 'America/New_York' }, cronExpr: '0 9 * * 1-5', nextRunAt: '2026-09-10T13:00:00.000Z' },
    // The scheduler runs 22-6 as 22:00 through 06:00 (here every second hour);
    // the next-run parser refuses a range that wraps.
    { timing: { cron: '0 22-6/2 * * *', timezone: 'America/New_York' }, cronExpr: '0 22-6/2 * * *', nextRunAt: '2026-09-10T02:00:00.000Z' },
    { timing: { recurrence, timezone: 'America/New_York' }, cronExpr: '', nextRunAt: '2026-09-23T04:00:00.000Z' },
  ])('previews exact timing without saving, then persists the same next occurrence: $cronExpr', async ({ timing, cronExpr, nextRunAt }) => {
    const preview = await harness.app.inject({ method: 'POST', url: '/api/v1/projects/site-a/schedule/preview', payload: timing })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json()).toEqual({ cronExpr, recurrence: 'recurrence' in timing ? recurrence : null, timezone: 'America/New_York', nextRunAt })
    expect(harness.db.select().from(schedules).all()).toEqual([])
    expect(harness.db.select().from(auditLog).all()).toEqual([])
    const saved = await harness.app.inject({ method: 'PUT', url: '/api/v1/projects/site-a/schedule', payload: timing })
    expect(saved.statusCode, saved.body).toBe(201)
    expect(saved.json()).toMatchObject(preview.json())
  })

  it.each([
    { preset: 'daily', timezone: 'Not/A_Timezone' },
    { cron: 'not cron' },
    { preset: 'daily', cron: '0 9 * * *' },
    { recurrence: { everyDays: 0, startDate: '2026-09-23', time: '00:00' } },
  ])('rejects invalid timing identically for preview and save: %j', async timing => {
    for (const [method, suffix] of [['POST', '/preview'], ['PUT', '']] as const) {
      const response = await harness.app.inject({ method, url: `/api/v1/projects/site-a/schedule${suffix}`, payload: timing })
      expect(response.statusCode, response.body).toBe(400)
    }
    expect(harness.db.select().from(schedules).all()).toEqual([])
  })

  it('returns the anchored next time without a running scheduler and preserves recurrence through pause/resume', async () => {
    const url = '/api/v1/projects/site-a/schedule'
    const payload = { recurrence, timezone: 'America/New_York', providers: ['openai'], expectedUpdatedAt: null }
    const created = await harness.app.inject({ method: 'PUT', url, payload })
    expect(created.statusCode).toBe(201)
    const schedule = created.json()
    expect(schedule).toMatchObject({ recurrence, cronExpr: '', preset: null, nextRunAt: '2026-09-23T04:00:00.000Z' })
    const listed = await harness.app.inject({ method: 'GET', url: '/api/v1/projects/site-a/schedules' })
    expect(listed.json()).toEqual([schedule])
    const paused = await harness.app.inject({ method: 'PUT', url, payload: { ...payload, enabled: false, expectedUpdatedAt: schedule.updatedAt } })
    expect(paused.statusCode).toBe(200)
    expect(paused.json()).toMatchObject({ recurrence, enabled: false, nextRunAt: null })
    vi.setSystemTime(new Date('2026-10-25T18:00:00Z'))
    const resumed = await harness.app.inject({ method: 'PUT', url, payload: { ...payload, expectedUpdatedAt: paused.json().updatedAt } })
    expect(resumed.statusCode).toBe(200)
    expect(resumed.json()).toMatchObject({ recurrence, nextRunAt: '2026-11-04T05:00:00.000Z' })
    const stale = await harness.app.inject({ method: 'PUT', url, payload: { ...payload, expectedUpdatedAt: schedule.updatedAt } })
    expect(stale.statusCode).toBe(409)
  })

  it('can save a paused recurrence without a future date while preview and enabling remain blocked', async () => {
    vi.setSystemTime(new Date('9999-12-31T23:59:59Z'))
    const url = '/api/v1/projects/site-a/schedule'
    const timing = { recurrence: { everyDays: 1, startDate: '9999-12-31', time: '00:00' }, timezone: 'UTC' }
    const paused = await harness.app.inject({ method: 'PUT', url, payload: { ...timing, enabled: false } })
    expect(paused.statusCode, paused.body).toBe(201)
    expect(paused.json()).toMatchObject({ enabled: false, nextRunAt: null, recurrence: timing.recurrence })
    for (const [method, suffix] of [['POST', '/preview'], ['PUT', '']] as const) {
      const response = await harness.app.inject({ method, url: `${url}${suffix}`, payload: timing })
      expect(response.statusCode, response.body).toBe(400)
      expect(response.json().error.message).toBe('Calendar recurrence has no valid future occurrence')
    }
    expect(harness.db.select().from(schedules).all()).toHaveLength(1)
    expect(harness.db.select().from(schedules).get()?.enabled).toBe(false)
  })

  it('clears obsolete timing when switching between cron and calendar modes', async () => {
    const url = '/api/v1/projects/site-a/schedule'
    await harness.app.inject({ method: 'PUT', url, payload: { preset: 'daily' } })
    const native = await harness.app.inject({ method: 'PUT', url, payload: { recurrence, timezone: 'America/New_York' } })
    expect(native.json()).toMatchObject({ recurrence, cronExpr: '', preset: null })
    const cron = await harness.app.inject({ method: 'PUT', url, payload: { preset: 'weekly' } })
    expect(cron.json()).toMatchObject({ recurrence: null, preset: 'weekly' })
    expect(cron.json().nextRunAt).not.toBe('2026-09-23T04:00:00.000Z')
  })

  it.each([
    { recurrence: { ...recurrence, startDate: '2026-02-29' } },
    { recurrence, timezone: 'Mars/Base' },
    { recurrence, cron: '0 0 * * *' },
  ])('rejects malformed recurrence without changing the saved schedule: %j', async (payload) => {
    const response = await harness.app.inject({ method: 'PUT', url: '/api/v1/projects/site-a/schedule', payload })
    expect(response.statusCode).toBe(400)
    expect(harness.db.select().from(schedules).all()).toEqual([])
  })
})


it('allows a scoped read key to preview timing without granting schedule writes or another project', async () => {
  const changed = vi.fn()
  const harness = await buildHarness(changed, true)
  const key = 'cnry_schedule_preview_read'
  harness.db.insert(apiKeys).values({ id: 'preview-reader', name: 'preview-reader', keyHash: hashApiKey(key), keyPrefix: key.slice(0, 9), scopes: ['read'], projectId: harness.projectId, createdAt: new Date().toISOString() }).run()
  try {
    const headers = { authorization: `Bearer ${key}` }
    const payload = { preset: 'daily@9', timezone: 'America/New_York' }
    const preview = await harness.app.inject({ method: 'POST', url: '/api/v1/projects/site-a/schedule/preview', headers, payload })
    expect(preview.statusCode, preview.body).toBe(200)
    const foreign = await harness.app.inject({ method: 'POST', url: '/api/v1/projects/site-b/schedule/preview', headers, payload })
    expect(foreign.statusCode).toBe(403)
    const save = await harness.app.inject({ method: 'PUT', url: '/api/v1/projects/site-a/schedule', headers, payload })
    expect(save.statusCode).toBe(403)
    expect(harness.db.select().from(schedules).all()).toEqual([])
    expect(harness.db.select().from(auditLog).all()).toEqual([])
    expect(changed).not.toHaveBeenCalled()
  } finally { await teardown(harness) }
})

it('keeps paused refreshes paused on 7.172 timing edits and checks grants on explicit resume', async () => {
  const changed = vi.fn()
  const harness = await buildHarness(changed, true)
  try {
    const key = 'cnry_legacy_schedule_writer'
    const { db, projectId } = harness
    const scopes = ['read', 'write']
    db.insert(apiKeys).values({
      id: 'legacy', name: 'legacy', keyHash: hashApiKey(key), keyPrefix: key.slice(0, 9),
      scopes, projectId, createdAt: new Date().toISOString(),
    }).run()
    const headers = { authorization: `Bearer ${key}`, 'user-agent': 'canonry-cli/7.172.0' }
    const save = (payload: object, client = headers) => harness.app.inject({ method: 'PUT', url: '/api/v1/projects/site-a/schedule', headers: client, payload })
    for (const kind of ['gbp-sync', 'ads-sync', 'data-refresh']) {
      const paused = await save({ kind, preset: 'daily', enabled: false })
      expect(paused.statusCode).toBe(201)
      const edited = await save({ kind, preset: 'weekly', expectedUpdatedAt: paused.json().updatedAt })
      expect(edited.json()).toMatchObject({ kind, enabled: false, preset: 'weekly', nextRunAt: null })
    }
    const stdio = { ...headers, 'user-agent': 'canonry-mcp' }
    const current = { ...stdio, 'x-canonry-integration-schedules': 'true' }
    const paused = db.select().from(schedules).where(eq(schedules.kind, SchedulableRunKinds['data-refresh'])).get()!
    const payload = { kind: 'data-refresh', preset: 'daily', enabled: true, expectedUpdatedAt: paused.updatedAt }
    for (const client of [headers, stdio, current]) {
      const denied = await save(payload, client)
      expect(denied.statusCode).toBe(403)
      expect(denied.json().error).toMatchObject({ code: 'FORBIDDEN', message: 'This action requires the "google-marketing.read-live" scope on your API key.' })
    }
    db.update(apiKeys).set({ scopes: [...scopes, 'ads.write', 'google-marketing.write', 'google-marketing.read-live'] }).run()
    const ambiguous = await save(payload, stdio)
    expect(ambiguous.statusCode).toBe(409)
    expect(ambiguous.json().error.message).toContain('canonry schedule enable site-a --kind data-refresh')
    expect(ambiguous.json().error).toMatchObject({ code: 'CONFLICT', details: { reason: 'legacy-mcp-resume', kind: 'data-refresh' } })
    expect(db.select().from(schedules).where(eq(schedules.id, paused.id)).get()).toEqual(paused)
    expect(changed).toHaveBeenCalledTimes(6)
    expect(db.select().from(auditLog).all()).toHaveLength(6)
    expect(db.select().from(schedules).where(eq(schedules.enabled, true)).all()).toEqual([])
    expect((await save({ ...payload, enabled: false }, stdio)).json()).toMatchObject({ enabled: false, preset: 'daily' })
    expect((await save(payload, stdio)).json().error.code).toBe('SCHEDULE_VERSION_CONFLICT')
    const resume = { ...payload, expectedUpdatedAt: undefined }
    expect((await save(resume)).json()).toMatchObject({ kind: 'data-refresh', enabled: true })
    expect((await save({ ...resume, enabled: false }, stdio)).json()).toMatchObject({ enabled: false })
    expect((await save(resume, current)).json()).toMatchObject({ kind: 'data-refresh', enabled: true })
    expect((await save(resume, stdio)).json()).toMatchObject({ kind: 'data-refresh', enabled: true })
  } finally { await teardown(harness) }
})

it('requires manual sync privileges alongside schedule writes for advertising and Tag Manager', async () => {
  const harness = await buildHarness(undefined, true)
  try {
    const key = 'cnry_schedule_write'
    harness.db.insert(apiKeys).values({
      id: 'writer', name: 'writer', keyHash: hashApiKey(key), keyPrefix: key.slice(0, 9),
      scopes: ['write'], projectId: harness.projectId, createdAt: new Date().toISOString(),
    }).run()
    const save = (kind: string, scopes: string[], enabled = true) => {
      harness.db.update(apiKeys).set({ scopes }).where(eq(apiKeys.id, 'writer')).run()
      return harness.app.inject({
        method: 'PUT', url: '/api/v1/projects/site-a/schedule',
        headers: { authorization: `Bearer ${key}` }, payload: { kind, preset: 'daily', enabled },
      })
    }
    for (const kind of ['google-ads-sync', 'gtm-sync']) {
      for (const [held, missing] of [['google-marketing.write', 'google-marketing.read-live'], ['google-marketing.read-live', 'google-marketing.write']] as const) {
        const denied = await save(kind, ['write', held])
        expect(denied.statusCode).toBe(403)
        expect(denied.json().error).toMatchObject({ code: 'FORBIDDEN', message: `This action requires the "${missing}" scope on your API key.` })
      }
      const granted = await save(kind, ['write', 'google-marketing.write', 'google-marketing.read-live'])
      expect(granted.statusCode, granted.body).toBe(201)
    }
    const denied = await save('ads-sync', ['write'])
    expect(denied.json().error).toMatchObject({ code: 'FORBIDDEN', message: 'This action requires the "ads.write" scope on your API key.' })
    expect((await save('ads-sync', ['write', 'ads.write'])).statusCode).toBe(201)

    const all = ['write', 'ads.write', 'google-marketing.write', 'google-marketing.read-live']
    for (const missing of all.slice(1)) {
      const absent = await save('data-refresh', all.filter(scope => scope !== missing))
      expect(absent.json().error).toMatchObject({ code: 'FORBIDDEN', message: `This action requires the "${missing}" scope on your API key.` })
    }
    expect((await save('data-refresh', all)).statusCode).toBe(201)
    const remove = (kind: string) => harness.app.inject({
      method: 'DELETE', url: `/api/v1/projects/site-a/schedule?kind=${kind}`, headers: { authorization: `Bearer ${key}` },
    })
    for (const [kind, grant] of [['ads-sync', 'ads.write'], ['google-ads-sync', 'google-marketing.write'], ['gtm-sync', 'google-marketing.read-live']] as const) {
      const denial = { code: 'FORBIDDEN', message: `This action requires the "${grant}" scope on your API key.` }
      const paused = await save(kind, all.filter(scope => scope !== grant), false)
      expect(paused.json().error).toMatchObject(denial)
      expect((await remove(kind)).json().error).toMatchObject(denial)
      const permitted = await save(kind, all, false)
      expect(permitted.json()).toMatchObject({ kind, enabled: false })
      await save(kind, all)
      expect((await remove(kind)).statusCode).toBe(204)
    }
    // Stopping the bundle stops provider work. With the bundle paused, removing
    // a dedicated timer does too, so ordinary schedule writers can do both.
    expect((await save('ads-sync', all)).statusCode).toBe(201)
    expect((await save('data-refresh', ['write'], false)).json()).toMatchObject({ kind: 'data-refresh', enabled: false })
    expect((await remove('ads-sync')).statusCode).toBe(204)
  } finally { await teardown(harness) }
})
