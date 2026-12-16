import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import { apiRoutes } from '@canonry/canonry-api-routes'
import { createClient, migrate, projects, schedules } from '@canonry/canonry-db'
import { addLogListener, type LogEntry } from '../src/logger.js'
import { Scheduler } from '../src/scheduler.js'

// SEO refresh crons as an older version stored them: the schedule route now
// refuses a cron the scheduler cannot run, but rows saved before stay. The
// doctor must call a schedule invalid exactly when the scheduler will not run it.
it.each([
  { cronExpr: '0 7 2 * *', timezone: 'UTC', runs: true },
  // A range that wraps past midnight. The scheduler runs it; the check read
  // it with the next-run parser, which refuses it, and called it invalid.
  { cronExpr: '*/30 22-6 * * *', timezone: 'UTC', runs: true },
  { cronExpr: '30 2 8-14 3 0', timezone: 'UTC', runs: true },
  // No time matches these two, yet the parser gave each a next time, so the
  // check passed them: 1#5 is never among days 1 to 7, and 02:30 on the second
  // Sunday of March falls in New York's daylight saving gap.
  { cronExpr: '0 0 1-7 * 1#5', timezone: 'UTC', runs: false },
  { cronExpr: '30 2 8-14 3 0', timezone: 'America/New_York', runs: false },
  // February 31: neither reads it.
  { cronExpr: '0 6 31 2 *', timezone: 'UTC', runs: false },
  // The scheduler cannot read a step on a single minute; the parser reads it as 5, 20, 35 and 50.
  { cronExpr: '5/15 * * * *', timezone: 'UTC', runs: false },
])('grades a stored SEO refresh cron $cronExpr in $timezone the way the scheduler does', async ({ cronExpr, timezone, runs }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-seo-schedule-parity-'))
  const db = createClient(path.join(directory, 'test.db'))
  migrate(db)
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: 'project', name: 'example', displayName: 'Example', canonicalDomain: 'example.test',
    country: 'US', language: 'en', createdAt: now, updatedAt: now,
  }).run()
  db.insert(schedules).values({
    id: 'seo-refresh', projectId: 'project', kind: 'seo-sync', cronExpr, timezone,
    enabled: true, enabledAt: now, providers: [], createdAt: now, updatedAt: now,
  }).run()
  const entries: LogEntry[] = []
  const removeListener = addLogListener(entry => {
    if (entry.module === 'Scheduler' && entry.kind === 'seo-sync') entries.push(entry)
  })
  const scheduler = new Scheduler(db, { onRunCreated: vi.fn() })
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  try {
    scheduler.upsert('project', 'seo-sync')
    expect(entries.map(entry => entry.action)).toEqual([runs ? 'cron.registered' : 'cron.invalid'])

    await app.ready()
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/example/doctor?check=seo.data.recent-refresh' })
    expect(response.statusCode, response.body).toBe(200)
    const [check] = (response.json() as { checks: Array<{ code: string }> }).checks
    expect(check?.code === 'seo.data.schedule-invalid', check?.code).toBe(!runs)
  } finally {
    scheduler.stop()
    removeListener()
    await app.close()
    db.$client.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
