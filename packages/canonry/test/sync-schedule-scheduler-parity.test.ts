import { afterEach, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { apiRoutes } from '@canonry/canonry-api-routes'
import { createClient, migrate, projects, schedules, trafficSources } from '@canonry/canonry-db'
import { addLogListener, type LogEntry } from '../src/logger.js'
import { Scheduler } from '../src/scheduler.js'

// The doctor calls a turned-on schedule ok only when the scheduler runs it.
// The doctor lives in api-routes and the scheduler here, and each reads the
// stored row with its own code, so this stores each timing and asks both. The
// schedule route refuses a timing the scheduler cannot run, so each row is
// written directly, as an older version could have saved it.

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const REGISTRATIONS = new Set(['cron.registered', 'cron.invalid', 'calendar.registered', 'calendar.invalid'])

it.each([
  { cron: '*/30 * * * *' },
  // cron-parser, which computes `nextRunAt`, reads these; node-cron refuses them.
  { cron: '5/15 * * * *' },
  { cron: '0 0 31 2 1' },
  { cron: '*/30\t* * * *' },
  // node-cron runs hours that wrap past midnight; cron-parser refuses the range.
  { cron: '*/30 22-6 * * *' },
  // `validateCron` reads each field with `parseInt`, so older versions stored these.
  { cron: '*/3O * * * *' },
  { cron: '0 6 31 2 *' },
  // node-cron reads these, yet no time matches them, so the scheduler cannot start them.
  { cron: '0 0 1-7 * 1#5' },
  { cron: '0 0 30W 2 *' },
  { cron: '0 0 1-7 * 1L' },
  { cron: '0 0 8-14 * 1#1' },
  { cron: '0 0 29-31 2 1#1' },
  // 02:30 on the second Sunday of March is in New York's daylight saving gap; UTC has it.
  { cron: '30 2 8-14 3 0', timezone: 'America/New_York' },
  { cron: '30 2 8-14 3 0' },
  { cron: '0 3 * * *', timezone: 'Mars/Olympus_Mons' },
  // The route's cron reader refuses a day name, but the scheduler runs it, so the doctor must too.
  { cron: '0 0 * * MON' },
  // A calendar schedule registers only when the strict schema parses its recurrence; an extra key fails it.
  { cron: '', recurrence: { everyDays: 1, startDate: '2026-11-01', time: '09:00' } },
  { cron: '', recurrence: { everyDays: 1, startDate: '2026-11-01', time: '09:00', note: 'x' } },
].map(row => ({ timezone: 'UTC', recurrence: null, ...row }))
  .map(row => ({ ...row, timing: row.recurrence ? `calendar ${JSON.stringify(row.recurrence)}` : row.cron })))('the doctor and the scheduler agree on $timing in $timezone', async ({ cron, timezone, recurrence }) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cnry-sync-schedule-parity-'))
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const db = createClient(path.join(tmp, 'test.db'))
  migrate(db)
  const now = new Date().toISOString()
  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId, name: 'demo', displayName: 'Demo', canonicalDomain: 'acme.example',
    country: 'US', language: 'en', providers: [], createdAt: now, updatedAt: now,
  }).run()
  const sourceId = crypto.randomUUID()
  db.insert(trafficSources).values({
    id: sourceId, projectId, sourceType: 'cloud-run', displayName: 'Demo Cloud Run', status: 'connected',
    lastSyncedAt: '2026-11-22T15:05:00.000Z', lastCursor: null, lastError: null, lastEventIds: null, archivedAt: null,
    configJson: { gcpProjectId: 'gcp-acme', serviceName: null, location: null, authMode: 'service-account' },
    createdAt: '2026-11-22T15:00:00.000Z', updatedAt: '2026-11-22T15:00:00.000Z',
  }).run()
  db.insert(schedules).values({
    id: crypto.randomUUID(), projectId, kind: 'traffic-sync', cronExpr: cron, timezone, recurrence: recurrence as never, sourceId,
    enabled: true, enabledAt: now, providers: [], createdAt: now, updatedAt: now,
  }).run()

  const scheduler = new Scheduler(db, { onRunCreated: vi.fn(), onTrafficSyncRequested: vi.fn() })
  cleanups.push(() => scheduler.stop())
  const actions: string[] = []
  cleanups.push(addLogListener((entry: LogEntry) => {
    if (entry.module === 'Scheduler' && entry.kind === 'traffic-sync' && REGISTRATIONS.has(entry.action)) actions.push(entry.action)
  }))
  scheduler.upsert(projectId, 'traffic-sync')
  expect(actions).toHaveLength(1)

  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  cleanups.push(() => app.close())
  await app.ready()
  const res = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/doctor?check=traffic.source.sync-schedule' })
  expect(res.statusCode, res.payload).toBe(200)
  const [check] = (res.json() as { checks: Array<{ status: string; code: string }> }).checks
  expect(`${check!.status} ${check!.code}`).toBe(actions[0]!.endsWith('.registered') ? 'ok traffic.sync-schedule.ok' : 'fail traffic.sync-schedule.invalid')
})
