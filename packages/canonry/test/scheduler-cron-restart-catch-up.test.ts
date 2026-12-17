import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createClient, migrate, projects, schedules, type DatabaseClient } from '@canonry/canonry-db'
import { Scheduler } from '../src/scheduler.js'

afterEach(() => { vi.useRealTimers() })

// At startup the scheduler starts a catch-up run for a stored nextRunAt in the
// past, so the stored time must be one the cron fires. node-cron fires a cron
// that limits both day fields only on days that match both: the first Monday
// on days 1 to 7 here is 2027-01-04. The parser used before stored 2026-12-21,
// a Monday outside those days, so a restart the next day started a run.
it('restarts a "first Monday" cron without a run it never had, and catches up the one it missed once', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-16T12:00:00Z'))
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-scheduler-restart-'))
  onTestFinished(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const db: DatabaseClient = createClient(path.join(tmpDir, 'test.db'))
  migrate(db)
  const created = new Date().toISOString()
  db.insert(projects).values({
    id: 'proj', name: 'restarts', displayName: 'Restarts', canonicalDomain: 'example.com', country: 'US', language: 'en',
    providers: ['openai'], createdAt: created, updatedAt: created,
  }).run()
  db.insert(schedules).values({
    id: 'first-monday', projectId: 'proj', kind: 'data-refresh', cronExpr: '0 7 1-7 * 1', timezone: 'UTC', enabled: true,
    providers: [], createdAt: created, updatedAt: created,
  }).run()

  const refreshed: string[] = []
  // One server process, started at `at` and stopped before the next one.
  const boot = (at: string) => {
    vi.setSystemTime(new Date(at))
    const scheduler = new Scheduler(db, {
      onRunCreated: () => {},
      getRunnableProviderNames: () => ['openai'],
      onDataRefreshRequested: name => refreshed.push(`${name} at ${at}`),
    })
    try {
      scheduler.start()
    } finally {
      scheduler.stop()
    }
    return db.select().from(schedules).where(eq(schedules.id, 'first-monday')).get()!.nextRunAt
  }

  expect(boot('2026-12-16T12:00:00Z')).toBe('2027-01-04T07:00:00.000Z')
  // A restart after 2026-12-21 starts nothing.
  expect(boot('2026-12-22T09:00:00Z')).toBe('2027-01-04T07:00:00.000Z')
  expect(refreshed).toEqual([])
  // The server was down on 2027-01-04, so the next start catches that run up,
  expect(boot('2027-01-05T09:00:00Z')).toBe('2027-02-01T07:00:00.000Z')
  expect(refreshed).toEqual(['restarts at 2027-01-05T09:00:00Z'])
  // and a restart soon after does not run it again.
  expect(boot('2027-01-05T09:05:00Z')).toBe('2027-02-01T07:00:00.000Z')
  expect(refreshed).toEqual(['restarts at 2027-01-05T09:00:00Z'])
})
