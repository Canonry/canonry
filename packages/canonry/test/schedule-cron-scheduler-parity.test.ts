import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import { apiRoutes } from '@canonry/canonry-api-routes'
import type { CalendarRecurrence } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, schedules, trafficSources } from '@canonry/canonry-db'
import { addLogListener, type LogEntry } from '../src/logger.js'
import { Scheduler } from '../src/scheduler.js'

// Timings as an older version stored them: the schedule route now refuses one
// the scheduler cannot run, but rows saved before stay. The doctor must call a
// schedule unrunnable exactly when the scheduler will not run it: the SEO
// refresh and traffic sync checks for their own kinds, and the schedules check
// for every other kind.
it.each([
  { cronExpr: '0 7 2 * *', timezone: 'UTC', runs: true },
  // A range that wraps past midnight. The scheduler runs it; the SEO check read
  // it with the next-run parser, which refuses it, and called it invalid.
  { cronExpr: '*/30 22-6 * * *', timezone: 'UTC', runs: true },
  { cronExpr: '30 2 8-14 3 0', timezone: 'UTC', runs: true },
  // No time matches these two, yet the parser gave each a next time, so the
  // SEO check passed them: 1#5 is never among days 1 to 7, and 02:30 on the
  // second Sunday of March falls in New York's daylight saving gap.
  { cronExpr: '0 0 1-7 * 1#5', timezone: 'UTC', runs: false },
  { cronExpr: '30 2 8-14 3 0', timezone: 'America/New_York', runs: false },
  // February 31: neither reads it.
  { cronExpr: '0 6 31 2 *', timezone: 'UTC', runs: false },
  // The scheduler cannot read a step on a single minute; the parser reads it as 5, 20, 35 and 50.
  { cronExpr: '5/15 * * * *', timezone: 'UTC', runs: false },
])('grades a stored cron $cronExpr in $timezone the way the scheduler does', gradesLikeTheScheduler)

// A calendar runs only while its stored recurrence is one this version reads,
// in a zone the scheduler knows. It registers one in any other zone, then
// never finds it a due time, so only the missing next run gives it away.
it.each([
  { timezone: 'UTC', recurrence: { everyDays: 2, startDate: '2026-11-01', time: '09:00' }, runs: true },
  { timezone: 'UTC', recurrence: { everyDays: 2, startDate: '2026-11-01', time: '09:00', weekday: 1 }, runs: false },
  { timezone: 'Mars/Olympus_Mons', recurrence: { everyDays: 2, startDate: '2026-11-01', time: '09:00' }, runs: false, registers: true },
])('grades a stored calendar $recurrence in $timezone the way the scheduler does', gradesLikeTheScheduler)

async function gradesLikeTheScheduler({ cronExpr = '', timezone, recurrence = null, runs, registers = runs }: { cronExpr?: string; timezone: string; recurrence?: CalendarRecurrence | null; runs: boolean; registers?: boolean }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-schedule-cron-parity-'))
  const db = createTestDatabase(path.join(directory, 'test.db'))
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: 'project', name: 'example', displayName: 'Example', canonicalDomain: 'example.test',
    country: 'US', language: 'en', createdAt: now, updatedAt: now,
  }).run()
  db.insert(trafficSources).values({
    id: 'source', projectId: 'project', sourceType: 'cloud-run', displayName: 'Example', status: 'connected',
    configJson: { gcpProjectId: 'example-gcp', serviceName: null, location: null, authMode: 'service-account' }, createdAt: now, updatedAt: now,
  }).run()
  const kinds = ['seo-sync', 'answer-visibility', 'traffic-sync'] as const
  for (const kind of kinds) {
    db.insert(schedules).values({
      id: `schedule-${kind}`, projectId: 'project', kind, cronExpr, timezone, recurrence, sourceId: kind === 'traffic-sync' ? 'source' : null,
      enabled: true, enabledAt: now, providers: [], createdAt: now, updatedAt: now,
    }).run()
  }
  const actions: Record<string, string[]> = { 'seo-sync': [], 'answer-visibility': [], 'traffic-sync': [] }
  const removeListener = addLogListener((entry: LogEntry) => {
    const kind = typeof entry.kind === 'string' ? entry.kind : ''
    if (entry.module === 'Scheduler' && kind in actions) actions[kind]!.push(entry.action)
  })
  const scheduler = new Scheduler(db, { onRunCreated: vi.fn(), onTrafficSyncRequested: vi.fn() })
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  try {
    for (const kind of kinds) scheduler.upsert('project', kind)
    const registration = `${recurrence ? 'calendar' : 'cron'}.${registers ? 'registered' : 'invalid'}`
    expect(actions).toEqual({ 'seo-sync': [registration], 'answer-visibility': [registration], 'traffic-sync': [registration] })
    if (recurrence) expect(db.select({ nextRunAt: schedules.nextRunAt }).from(schedules).all().map(row => row.nextRunAt !== null)).toEqual([runs, runs, runs])

    await app.ready()
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/example/doctor?check=seo.data.recent-refresh,traffic.source.sync-schedule,schedules.cron.runnable' })
    expect(response.statusCode, response.body).toBe(200)
    const checks = (response.json() as { checks: Array<{ id: string; code: string; details?: { schedules?: Array<{ kind: string }> } }> }).checks
    const seo = checks.find(check => check.id === 'seo.data.recent-refresh')
    expect(seo?.code === 'seo.data.schedule-invalid', seo?.code).toBe(!runs)
    const traffic = checks.find(check => check.id === 'traffic.source.sync-schedule')
    expect(traffic?.code).toBe(runs ? 'traffic.sync-schedule.ok' : 'traffic.sync-schedule.invalid')
    // The schedules check grades the answer-visibility row and leaves the
    // other two to their own checks, so a bad timing is reported once.
    const general = checks.find(check => check.id === 'schedules.cron.runnable')
    expect(general?.code).toBe(runs ? 'schedules.cron.ok' : 'schedules.cron.unrunnable')
    expect(general?.details?.schedules?.map(row => row.kind)).toEqual(runs ? undefined : ['answer-visibility'])
  } finally {
    scheduler.stop()
    removeListener()
    await app.close()
    db.$client.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
}
