import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import { apiRoutes } from '@canonry/canonry-api-routes'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, schedules } from '@canonry/canonry-db'
import { addLogListener, type LogEntry } from '../src/logger.js'
import { Scheduler } from '../src/scheduler.js'

// Crons as an older version stored them: the schedule route now refuses a cron
// the scheduler cannot run, but rows saved before stay. The doctor must call a
// schedule unrunnable exactly when the scheduler will not run it: the SEO
// refresh check for its own kind, and the schedules check for every other kind.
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
])('grades a stored cron $cronExpr in $timezone the way the scheduler does', async ({ cronExpr, timezone, runs }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-schedule-cron-parity-'))
  const db = createTestDatabase(path.join(directory, 'test.db'))
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: 'project', name: 'example', displayName: 'Example', canonicalDomain: 'example.test',
    country: 'US', language: 'en', createdAt: now, updatedAt: now,
  }).run()
  for (const kind of ['seo-sync', 'answer-visibility'] as const) {
    db.insert(schedules).values({
      id: `schedule-${kind}`, projectId: 'project', kind, cronExpr, timezone,
      enabled: true, enabledAt: now, providers: [], createdAt: now, updatedAt: now,
    }).run()
  }
  const actions: Record<string, string[]> = { 'seo-sync': [], 'answer-visibility': [] }
  const removeListener = addLogListener((entry: LogEntry) => {
    const kind = typeof entry.kind === 'string' ? entry.kind : ''
    if (entry.module === 'Scheduler' && kind in actions) actions[kind]!.push(entry.action)
  })
  const scheduler = new Scheduler(db, { onRunCreated: vi.fn() })
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  try {
    scheduler.upsert('project', 'seo-sync')
    scheduler.upsert('project', 'answer-visibility')
    const registration = runs ? 'cron.registered' : 'cron.invalid'
    expect(actions).toEqual({ 'seo-sync': [registration], 'answer-visibility': [registration] })

    await app.ready()
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/example/doctor?check=seo.data.recent-refresh,schedules.cron.runnable' })
    expect(response.statusCode, response.body).toBe(200)
    const checks = (response.json() as { checks: Array<{ id: string; code: string; details?: { schedules?: Array<{ kind: string }> } }> }).checks
    const seo = checks.find(check => check.id === 'seo.data.recent-refresh')
    expect(seo?.code === 'seo.data.schedule-invalid', seo?.code).toBe(!runs)
    // The schedules check grades the answer-visibility row and leaves the
    // seo-sync row to the SEO check, so a bad SEO cron is reported once.
    const crons = checks.find(check => check.id === 'schedules.cron.runnable')
    expect(crons?.code).toBe(runs ? 'schedules.cron.ok' : 'schedules.cron.unrunnable')
    expect(crons?.details?.schedules?.map(row => row.kind)).toEqual(runs ? undefined : ['answer-visibility'])
  } finally {
    scheduler.stop()
    removeListener()
    await app.close()
    db.$client.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
