import { afterEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify, { type FastifyInstance } from 'fastify'
import { and, eq } from 'drizzle-orm'
import { apiRoutes, toAlertView, type GoogleConnectionRecord, type GoogleConnectionStore } from '@canonry/canonry-api-routes'
import type { HealthWebhookPayload } from '@canonry/canonry-contracts'
import { createClient, migrate, notifications, projects, schedules, trafficSources } from '@canonry/canonry-db'
import { Notifier } from '../src/notifier.js'

// A schedule check also stops reporting its problem when the project no
// longer needs the schedule: the traffic authority moved to a source nothing
// pulls, or the last Google connection was removed. The recovery alert then
// names the cleared code, so its line must hold in both cases, never claim a
// schedule that does not exist.

type HealthPayload = { event: string; health: HealthWebhookPayload['health'] }

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const CONNECTED_AT = '2026-11-22T15:00:00.000Z'

/** A Google connection store held in memory, shaped like the rows config.yaml keeps. */
function googleStore(records: GoogleConnectionRecord[]): GoogleConnectionStore {
  const find = (domain: string, type: string) => records.find(row => row.domain === domain && row.connectionType === type)
  return {
    listConnections: domain => records.filter(row => row.domain === domain),
    getConnection: (domain, type) => find(domain, type),
    upsertConnection: (connection) => { records.push(connection); return connection },
    updateConnection: (domain, type, patch) => {
      const row = find(domain, type)
      if (row) Object.assign(row, patch)
      return row
    },
    deleteConnection: (domain, type) => {
      const index = records.findIndex(row => row.domain === domain && row.connectionType === type)
      if (index < 0) return false
      records.splice(index, 1)
      return true
    },
  }
}

const searchConsole = (): GoogleConnectionRecord => ({
  domain: 'acme.example', connectionType: 'gsc', propertyId: 'sc-domain:acme.example', sitemapUrl: null,
  accessToken: 'test-access-token', refreshToken: 'test-refresh-token', tokenExpiresAt: '2026-11-22T16:00:00.000Z',
  scopes: ['https://www.googleapis.com/auth/webmasters.readonly'], createdByProjectId: null,
  createdAt: CONNECTED_AT, updatedAt: CONNECTED_AT,
})

async function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cnry-sync-schedule-recovery-'))
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const db = createClient(path.join(tmp, 'test.db'))
  migrate(db)
  const now = new Date().toISOString()
  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId, name: 'demo', displayName: 'Demo', canonicalDomain: 'acme.example',
    country: 'US', language: 'en', providers: [], createdAt: now, updatedAt: now,
  }).run()
  db.insert(notifications).values({
    id: crypto.randomUUID(), projectId, channel: 'webhook',
    config: { url: 'https://hooks.example/health', events: ['health.degraded', 'health.recovered'] },
    enabled: true, createdAt: now, updatedAt: now,
  } as never).run()

  const app: FastifyInstance = Fastify()
  app.register(apiRoutes, {
    db,
    skipAuth: true,
    googleConnectionStore: googleStore([searchConsole()]),
    // The Google routes register only with OAuth configured, as on a server that can connect Google.
    googleStateSecret: 'test-state-secret',
    getGoogleAuthConfig: () => ({ clientId: 'client-id.apps.googleusercontent.com', clientSecret: 'client-secret' }),
  })
  cleanups.push(() => app.close())
  await app.ready()

  // Connected and synced once at connect.
  const cloudRun = crypto.randomUUID()
  db.insert(trafficSources).values({
    id: cloudRun, projectId, sourceType: 'cloud-run', displayName: 'Demo Cloud Run', status: 'connected',
    lastSyncedAt: '2026-11-22T15:05:00.000Z', lastCursor: null, lastError: null, lastEventIds: null, archivedAt: null,
    configJson: { gcpProjectId: 'gcp-acme', serviceName: null, location: null, authMode: 'service-account' },
    createdAt: CONNECTED_AT, updatedAt: CONNECTED_AT,
  }).run()

  const notifier = new Notifier(db, 'https://canonry.test')
  const sent: HealthPayload[] = []
  vi.spyOn(notifier as unknown as { sendWebhook: (url: string, payload: unknown) => Promise<boolean> }, 'sendWebhook')
    .mockImplementation(async (_url, payload) => { sent.push(payload as HealthPayload); return true })

  /**
   * A health pass as `onDoctorRequested` runs one: the doctor route's results,
   * then the notifier. It runs the two schedule checks only; the rest of the
   * scheduled set reads unrelated state, and the Google auth check calls Google.
   */
  const healthPass = async (checkedAt: string) => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/doctor?check=traffic.source.sync-schedule,data-refresh.schedule' })
    expect(res.statusCode, res.payload).toBe(200)
    const checks = (res.json() as { checks: Array<{ id: string; status: string; code: string }> }).checks
    const codes = Object.fromEntries(checks.map(check => [check.id, `${check.status} ${check.code}`]))
    return { codes, event: await notifier.onHealthChecked(projectId, { checks: checks as never, checkedAt }) }
  }
  /** Writes through the schedule route: 201 when it creates the project's schedule of that kind, 200 when it updates it. */
  const setSchedule = async (payload: Record<string, unknown>, expected: 200 | 201 = 201) => {
    const res = await app.inject({ method: 'PUT', url: '/api/v1/projects/demo/schedule', payload })
    expect(res.statusCode, res.payload).toBe(expected)
  }
  return { db, app, projectId, cloudRun, sent, healthPass, setSchedule }
}

const TRAFFIC_FIXED = 'The traffic source has a working sync schedule, or no longer needs one.'
const REFRESH_FIXED = 'Data refresh is scheduled, or no connected source needs it.'
const trafficSync = (sourceId: string, extra: Record<string, unknown> = {}) => ({ kind: 'traffic-sync', cron: '*/30 * * * *', sourceId, ...extra })
const dataRefresh = (extra: Record<string, unknown> = {}) => ({ kind: 'data-refresh', cron: '30 12 * * *', ...extra })
type Sources = { cloudRun: string; staged: string }

describe('a schedule check that stops applying', () => {
  it('tells the operator the traffic source no longer needs a schedule after a switch to log import', async () => {
    const { db, app, projectId, sent, healthPass, setSchedule } = await setup()
    await setSchedule({ kind: 'data-refresh', cron: '30 12 * * *' })
    // An access-log import staged beside the unscheduled Cloud Run source.
    const logImport = crypto.randomUUID()
    db.insert(trafficSources).values({
      id: logImport, projectId, sourceType: 'generic-log', displayName: 'Demo access logs', status: 'paused',
      lastSyncedAt: null, lastCursor: null, lastError: null, lastEventIds: null, archivedAt: null,
      configJson: {}, createdAt: CONNECTED_AT, updatedAt: CONNECTED_AT,
    }).run()

    const unscheduled = await healthPass('2026-11-23T05:00:00.000Z')
    expect(unscheduled.codes).toEqual({
      'traffic.source.sync-schedule': 'fail traffic.sync-schedule.missing',
      'data-refresh.schedule': 'ok data-refresh.schedule.ok',
    })
    expect(unscheduled.event).toBe('health.degraded')

    // The log import becomes the project's traffic authority. Nothing pulls it, so no schedule exists or is needed.
    const activated = await app.inject({ method: 'POST', url: `/api/v1/projects/demo/traffic/sources/${logImport}/activate` })
    expect(activated.statusCode, activated.payload).toBe(200)

    const switched = await healthPass('2026-11-24T05:00:00.000Z')
    expect(switched.codes['traffic.source.sync-schedule']).toBe('skipped traffic.sync-schedule.push-only')
    expect(switched.event).toBe('health.recovered')
    const recovery = sent.at(-1)!
    expect(recovery.health.cleared).toEqual(['traffic.sync-schedule.missing'])
    expect(toAlertView(recovery as never).body).toBe('The traffic source has a working sync schedule, or no longer needs one.')
  })

  it('tells the operator no connected source needs data refresh after Search Console is disconnected', async () => {
    const { app, cloudRun, sent, healthPass, setSchedule } = await setup()
    await setSchedule({ kind: 'traffic-sync', cron: '*/30 * * * *', sourceId: cloudRun })

    const unscheduled = await healthPass('2026-11-23T05:00:00.000Z')
    expect(unscheduled.codes).toEqual({
      'traffic.source.sync-schedule': 'ok traffic.sync-schedule.ok',
      'data-refresh.schedule': 'warn data-refresh.schedule.missing',
    })
    expect(unscheduled.event).toBe('health.degraded')

    const disconnected = await app.inject({ method: 'DELETE', url: '/api/v1/projects/demo/google/connections/gsc' })
    expect(disconnected.statusCode, disconnected.payload).toBe(204)

    const after = await healthPass('2026-11-24T05:00:00.000Z')
    expect(after.codes['data-refresh.schedule']).toBe('skipped data-refresh.schedule.not-connected')
    expect(after.event).toBe('health.recovered')
    const recovery = sent.at(-1)!
    expect(recovery.health.cleared).toEqual(['data-refresh.schedule.missing'])
    expect(toAlertView(recovery as never).body).toBe('Data refresh is scheduled, or no connected source needs it.')
  })
})

// Each code a schedule check can clear has its own recovery line, so every
// one is driven from its failing state to ok through the schedule route.
describe('a schedule finding the schedule route fixes', () => {
  it.each([
    { code: 'traffic.sync-schedule.missing', status: 'fail', line: TRAFFIC_FIXED, broken: null, fixed: (s: Sources) => trafficSync(s.cloudRun) },
    { code: 'traffic.sync-schedule.disabled', status: 'fail', line: TRAFFIC_FIXED, broken: (s: Sources) => trafficSync(s.cloudRun, { enabled: false }), fixed: (s: Sources) => trafficSync(s.cloudRun) },
    { code: 'traffic.sync-schedule.other-source', status: 'fail', line: TRAFFIC_FIXED, broken: (s: Sources) => trafficSync(s.staged), fixed: (s: Sources) => trafficSync(s.cloudRun) },
    // The scheduler cannot read a step on a single minute. The route now refuses it, so `stored` writes it the way an older version saved it.
    { code: 'traffic.sync-schedule.invalid', status: 'fail', line: TRAFFIC_FIXED, broken: (s: Sources) => trafficSync(s.cloudRun), stored: '5/15 * * * *', fixed: (s: Sources) => trafficSync(s.cloudRun) },
    { code: 'data-refresh.schedule.missing', status: 'warn', line: REFRESH_FIXED, broken: null, fixed: () => dataRefresh() },
    { code: 'data-refresh.schedule.disabled', status: 'warn', line: REFRESH_FIXED, broken: () => dataRefresh({ enabled: false }), fixed: () => dataRefresh() },
    { code: 'data-refresh.schedule.invalid', status: 'warn', line: REFRESH_FIXED, broken: () => dataRefresh(), stored: '5/15 * * * *', fixed: () => dataRefresh() },
  ] as Array<{ code: string; status: string; line: string; broken: ((s: Sources) => Record<string, unknown>) | null; stored?: string; fixed: (s: Sources) => Record<string, unknown> }>)('clears $code with its recovery line', async ({ code, status, line, broken, stored, fixed }) => {
    const { db, projectId, cloudRun, sent, healthPass, setSchedule } = await setup()
    // A Vercel source staged beside the connected Cloud Run one.
    const staged = crypto.randomUUID()
    db.insert(trafficSources).values({
      id: staged, projectId, sourceType: 'vercel', displayName: 'Demo Vercel', status: 'paused',
      lastSyncedAt: null, lastCursor: null, lastError: null, lastEventIds: null, archivedAt: null,
      configJson: { projectId: 'prj_acme', teamId: 'team_acme', environment: 'production' },
      createdAt: CONNECTED_AT, updatedAt: CONNECTED_AT,
    }).run()
    const sources = { cloudRun, staged }
    const traffic = code.startsWith('traffic.')
    const checkId = traffic ? 'traffic.source.sync-schedule' : 'data-refresh.schedule'
    // The other schedule check passes throughout, so this one decides each event.
    await setSchedule(traffic ? dataRefresh() : trafficSync(cloudRun))
    if (broken) await setSchedule(broken(sources))
    if (stored) {
      const kind = traffic ? 'traffic-sync' : 'data-refresh'
      db.update(schedules).set({ cronExpr: stored }).where(and(eq(schedules.projectId, projectId), eq(schedules.kind, kind))).run()
    }

    const before = await healthPass('2026-11-23T05:00:00.000Z')
    expect(before.codes[checkId]).toBe(`${status} ${code}`)
    expect(before.event).toBe('health.degraded')

    await setSchedule(fixed(sources), broken ? 200 : 201)
    const after = await healthPass('2026-11-24T05:00:00.000Z')
    expect(after.codes[checkId]).toBe(traffic ? 'ok traffic.sync-schedule.ok' : 'ok data-refresh.schedule.ok')
    expect(after.event).toBe('health.recovered')
    const recovery = sent.at(-1)!
    expect(recovery.health.cleared).toEqual([code])
    expect(toAlertView(recovery as never).body).toBe(line)
  })
})
