import { afterEach, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { apiRoutes, type GoogleConnectionRecord, type GoogleConnectionStore } from '@canonry/canonry-api-routes'
import { createClient, migrate, projects, schedules, trafficSources } from '@canonry/canonry-db'
import { invokeCli } from './cli-test-utils.js'
import { shellWords } from './helpers/shell-words.js'

// Each schedule finding prints one command that fixes it. This runs the
// command as printed, through the CLI and a listening server, against the
// stored row behind the finding, and expects the check to pass afterwards.
// The CLI keeps every setting a command leaves out, the zone included, so a
// row stored with a zone the route refuses needs the command to set one.

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllEnvs()
  process.exitCode = 0
})

const TRAFFIC = 'traffic.source.sync-schedule'
const REFRESH = 'data-refresh.schedule'
const STORED_AT = '2026-11-22T15:00:00.000Z'

type StoredSchedule = {
  kind: 'traffic-sync' | 'data-refresh'
  cronExpr: string
  timezone: string
  enabled?: boolean
  /** A calendar schedule's timing; its `cronExpr` is then empty. */
  recurrence?: { everyDays: number; startDate: string; time: string }
  /** The traffic source the row syncs: the connected one unless `staged`. */
  source?: 'staged'
}

const searchConsole: GoogleConnectionRecord = {
  domain: 'acme.example', connectionType: 'gsc', propertyId: 'sc-domain:acme.example', sitemapUrl: null,
  accessToken: 'test-access-token', refreshToken: 'test-refresh-token', tokenExpiresAt: '2026-11-22T16:00:00.000Z',
  scopes: ['https://www.googleapis.com/auth/webmasters.readonly'], createdByProjectId: null,
  createdAt: STORED_AT, updatedAt: STORED_AT,
}

/** Search Console connected for the project's domain, and nothing else. */
const googleStore: GoogleConnectionStore = {
  listConnections: domain => (domain === searchConsole.domain ? [searchConsole] : []),
  getConnection: (domain, type) => (domain === searchConsole.domain && type === 'gsc' ? searchConsole : undefined),
  upsertConnection: connection => connection,
  updateConnection: () => undefined,
  deleteConnection: () => false,
}

async function setup(stored: StoredSchedule | null) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cnry-sync-schedule-fix-'))
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const database = path.join(tmp, 'data.db')
  const db = createClient(database)
  migrate(db)
  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId, name: 'demo', displayName: 'Demo', canonicalDomain: 'acme.example',
    country: 'US', language: 'en', providers: [], createdAt: STORED_AT, updatedAt: STORED_AT,
  }).run()
  const connected = crypto.randomUUID()
  const staged = crypto.randomUUID()
  db.insert(trafficSources).values([
    {
      id: connected, projectId, sourceType: 'cloud-run', displayName: 'Demo Cloud Run', status: 'connected',
      lastSyncedAt: '2026-11-22T15:05:00.000Z', lastCursor: null, lastError: null, lastEventIds: null, archivedAt: null,
      configJson: { gcpProjectId: 'gcp-acme', serviceName: null, location: null, authMode: 'service-account' },
      createdAt: STORED_AT, updatedAt: STORED_AT,
    },
    {
      id: staged, projectId, sourceType: 'vercel', displayName: 'Demo Vercel', status: 'paused',
      lastSyncedAt: null, lastCursor: null, lastError: null, lastEventIds: null, archivedAt: null,
      configJson: { projectId: 'prj_acme', teamId: 'team_acme', environment: 'production' },
      createdAt: STORED_AT, updatedAt: STORED_AT,
    },
  ]).run()
  if (stored) {
    // Written directly: the schedule route refuses each of these timings now.
    db.insert(schedules).values({
      id: crypto.randomUUID(), projectId, kind: stored.kind, cronExpr: stored.cronExpr, timezone: stored.timezone,
      sourceId: stored.kind === 'traffic-sync' ? (stored.source === 'staged' ? staged : connected) : null,
      recurrence: stored.recurrence ?? null,
      enabled: stored.enabled ?? true, enabledAt: STORED_AT, providers: [], createdAt: STORED_AT, updatedAt: STORED_AT,
    }).run()
  }

  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true, googleConnectionStore: googleStore })
  cleanups.push(() => app.close())
  await app.listen({ port: 0, host: '127.0.0.1' })
  const { port } = app.server.address() as AddressInfo
  fs.writeFileSync(path.join(tmp, 'config.yaml'), `apiUrl: http://127.0.0.1:${port}\ndatabase: ${database}\napiKey: cnry_printed_fix\nproviders: {}\n`)
  vi.stubEnv('CANONRY_CONFIG_DIR', tmp)
  vi.stubEnv('CANONRY_BASE_PATH', '')
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')

  const grade = async (checkId: string) => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/projects/demo/doctor?check=${checkId}` })
    expect(res.statusCode, res.payload).toBe(200)
    const [check] = (res.json() as { checks: Array<{ status: string; code: string; remediation?: string }> }).checks
    return check!
  }
  const timing = () => db.select({ cronExpr: schedules.cronExpr, timezone: schedules.timezone, recurrence: schedules.recurrence }).from(schedules).get()
  return { grade, timing }
}

it.each([
  // Controls: each stored zone is one the route accepts.
  { finding: 'no traffic-sync schedule', check: TRAFFIC, stored: null, before: 'fail traffic.sync-schedule.missing' },
  { finding: 'a traffic-sync cron the scheduler cannot read', check: TRAFFIC, stored: { kind: 'traffic-sync', cronExpr: '5/15 * * * *', timezone: 'UTC' }, before: 'fail traffic.sync-schedule.invalid' },
  { finding: 'a data-refresh cron the scheduler cannot read', check: REFRESH, stored: { kind: 'data-refresh', cronExpr: '5/15 * * * *', timezone: 'UTC' }, before: 'warn data-refresh.schedule.invalid' },
  // The CLI would resend these unknown zones, which the route refuses.
  { finding: 'a traffic-sync schedule in an unknown zone', check: TRAFFIC, stored: { kind: 'traffic-sync', cronExpr: '*/30 * * * *', timezone: 'Not/AZone' }, before: 'fail traffic.sync-schedule.invalid' },
  { finding: 'a data-refresh schedule in an unknown zone', check: REFRESH, stored: { kind: 'data-refresh', cronExpr: '30 12 * * *', timezone: 'Not/AZone' }, before: 'warn data-refresh.schedule.invalid' },
  { finding: 'another source\'s traffic-sync schedule in an unknown zone', check: TRAFFIC, stored: { kind: 'traffic-sync', cronExpr: '*/30 * * * *', timezone: 'Not/AZone', source: 'staged' }, before: 'fail traffic.sync-schedule.other-source' },
  // Turned off. `schedule enable` resends the stored timing and zone, so it fixes only a row the route would save as it is.
  { finding: 'a turned-off traffic-sync schedule', check: TRAFFIC, stored: { kind: 'traffic-sync', cronExpr: '*/30 * * * *', timezone: 'UTC', enabled: false }, before: 'fail traffic.sync-schedule.disabled', prints: 'schedule enable' },
  { finding: 'a turned-off data-refresh schedule', check: REFRESH, stored: { kind: 'data-refresh', cronExpr: '30 12 * * *', timezone: 'UTC', enabled: false }, before: 'warn data-refresh.schedule.disabled', prints: 'schedule enable' },
  { finding: 'a turned-off traffic-sync calendar schedule', check: TRAFFIC, stored: { kind: 'traffic-sync', cronExpr: '', timezone: 'America/New_York', recurrence: { everyDays: 1, startDate: '2026-11-01', time: '06:00' }, enabled: false }, before: 'fail traffic.sync-schedule.disabled', prints: 'schedule enable' },
  { finding: 'a turned-off data-refresh calendar schedule', check: REFRESH, stored: { kind: 'data-refresh', cronExpr: '', timezone: 'UTC', recurrence: { everyDays: 3650, startDate: '2016-01-04', time: '06:00' }, enabled: false }, before: 'warn data-refresh.schedule.disabled', prints: 'schedule enable' },
  // The scheduler runs this cron, but the route's cron reader refuses the day name.
  { finding: 'a turned-off traffic-sync cron the route refuses', check: TRAFFIC, stored: { kind: 'traffic-sync', cronExpr: '0 0 * * MON', timezone: 'UTC', enabled: false }, before: 'fail traffic.sync-schedule.disabled', prints: 'schedule set' },
  { finding: 'a turned-off traffic-sync cron the scheduler cannot read', check: TRAFFIC, stored: { kind: 'traffic-sync', cronExpr: '5/15 * * * *', timezone: 'UTC', enabled: false }, before: 'fail traffic.sync-schedule.disabled', prints: 'schedule set' },
  { finding: 'a turned-off data-refresh cron the scheduler cannot read', check: REFRESH, stored: { kind: 'data-refresh', cronExpr: '5/15 * * * *', timezone: 'UTC', enabled: false }, before: 'warn data-refresh.schedule.disabled', prints: 'schedule set' },
  { finding: 'a turned-off data-refresh schedule in an unknown zone', check: REFRESH, stored: { kind: 'data-refresh', cronExpr: '30 12 * * *', timezone: 'Not/AZone', enabled: false }, before: 'warn data-refresh.schedule.disabled', prints: 'schedule set' },
] as Array<{ finding: string; check: string; stored: StoredSchedule | null; before: string; prints?: string }>)('the printed fix for $finding clears it', async ({ check, stored, before, prints }) => {
  const { grade, timing } = await setup(stored)
  const broken = await grade(check)
  expect(`${broken.status} ${broken.code}`).toBe(before)
  const command = /`(canonry [^`]+)`/.exec(broken.remediation ?? '')?.[1]
  expect(command, broken.remediation).toBeDefined()
  if (prints) expect(command).toMatch(new RegExp(`^canonry ${prints} `))

  const result = await invokeCli(shellWords(command!).slice(1))
  expect(result.exitCode, `${command}\n${result.stderr}`).toBeUndefined()

  const fixed = await grade(check)
  expect(`${fixed.status} ${fixed.code}`).toBe(check === TRAFFIC ? 'ok traffic.sync-schedule.ok' : 'ok data-refresh.schedule.ok')
  // Turning a schedule back on keeps its timing: a calendar stays a calendar.
  if (prints === 'schedule enable') {
    expect(timing()).toEqual({ cronExpr: stored!.cronExpr, timezone: stored!.timezone, recurrence: stored!.recurrence ?? null })
  }
})
