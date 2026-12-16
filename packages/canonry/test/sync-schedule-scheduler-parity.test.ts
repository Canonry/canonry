import { afterEach, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { apiRoutes } from '@canonry/canonry-api-routes'
import { createClient, migrate, projects, trafficSources } from '@canonry/canonry-db'
import { addLogListener, type LogEntry } from '../src/logger.js'
import { Scheduler } from '../src/scheduler.js'

// The doctor calls a turned-on schedule ok only when the scheduler runs it.
// The doctor lives in api-routes and the scheduler here, and each reads the
// stored row with its own code, so this stores each timing through the
// schedule route and asks both.

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

it.each([
  '*/30 * * * *',
  // cron-parser, which computes `nextRunAt`, reads these; node-cron refuses them.
  '5/15 * * * *',
  '0 0 31 2 1',
  '*/30\t* * * *',
  // node-cron runs hours that wrap past midnight; cron-parser refuses the range.
  '*/30 22-6 * * *',
  // `validateCron` reads each field with `parseInt`, so the route stores these.
  '*/3O * * * *',
  '0 6 31 2 *',
])('the doctor and the scheduler agree on %j', async (cron) => {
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

  const scheduler = new Scheduler(db, {
    onRunCreated: vi.fn(), onTrafficSyncRequested: vi.fn(), onGbpSyncRequested: vi.fn(), onAdsSyncRequested: vi.fn(),
    onDataRefreshRequested: vi.fn(), onDoctorRequested: vi.fn(), onBacklinksSyncRequested: vi.fn(),
    onSiteAuditRequested: vi.fn(), onSeoSyncRequested: vi.fn(),
  })
  cleanups.push(() => scheduler.stop())
  const logs: LogEntry[] = []
  cleanups.push(addLogListener(entry => { if (entry.module === 'Scheduler') logs.push(entry) }))
  const app = Fastify()
  // The server's wiring: a schedule write registers or removes the task.
  app.register(apiRoutes, {
    db,
    skipAuth: true,
    onScheduleUpdated: (action, id, kind) => { if (action === 'upsert') scheduler.upsert(id, kind); else scheduler.remove(id, kind) },
  })
  cleanups.push(() => app.close())
  await app.ready()

  const stored = await app.inject({ method: 'PUT', url: '/api/v1/projects/demo/schedule', payload: { kind: 'traffic-sync', cron, sourceId } })
  expect(stored.statusCode, stored.payload).toBe(201)
  const actions = logs.map(entry => entry.action).filter(action => action === 'cron.registered' || action === 'cron.invalid')
  expect(actions).toHaveLength(1)

  const res = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/doctor?check=traffic.source.sync-schedule' })
  expect(res.statusCode, res.payload).toBe(200)
  const [check] = (res.json() as { checks: Array<{ status: string; code: string }> }).checks
  expect(`${check!.status} ${check!.code}`).toBe(actions[0] === 'cron.registered' ? 'ok traffic.sync-schedule.ok' : 'fail traffic.sync-schedule.invalid')
})
