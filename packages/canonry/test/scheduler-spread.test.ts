import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, projects, schedules } from '@canonry/canonry-db'

/**
 * Background syncs start at a fixed offset after their cron minute, so every
 * project's hourly jobs do not hit DNS and Google in the same second. The cron
 * library's schedule() is stubbed so a test can fire a minute by hand; the rest
 * is real, as the scheduler asks it whether a cron can run before scheduling.
 */
const cron = vi.hoisted(() => ({ tasks: new Map<string, () => void>() }))
vi.mock('node-cron', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node-cron')>()
  return {
    ...actual,
    default: {
      ...actual.default,
      schedule: (expr: string, fire: () => void) => {
        cron.tasks.set(`${expr}#${cron.tasks.size}`, fire)
        return { stop: () => {}, destroy: () => {} }
      },
    },
  }
})

const { SCHEDULE_SPREAD_MS, Scheduler, scheduleSpreadMs } = await import('../src/scheduler.js')

describe('scheduleSpreadMs', () => {
  it('gives each project and kind its own stable offset inside the window', () => {
    const offsets = Array.from({ length: 50 }, (_, i) => scheduleSpreadMs(`project-${i}`, 'traffic-sync'))
    expect(offsets.every(ms => ms >= 0 && ms < SCHEDULE_SPREAD_MS)).toBe(true)
    // Stable hour to hour, and actually spread rather than one shared second.
    expect(scheduleSpreadMs('project-1', 'traffic-sync')).toBe(offsets[1])
    expect(new Set(offsets.map(ms => Math.floor(ms / 10_000))).size).toBeGreaterThan(5)
    expect(scheduleSpreadMs('project-1', 'traffic-sync', 0)).toBe(0)
  })
})

describe('a spread scheduler', () => {
  let tmpDir: string
  let db: ReturnType<typeof createClient>
  const synced: string[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'))
    cron.tasks.clear()
    synced.length = 0
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-scheduler-spread-'))
    db = createTestDatabase(path.join(tmpDir, 'test.db'))
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: 'proj_1', name: 'spread', displayName: 'Spread', canonicalDomain: 'spread.example',
      country: 'US', language: 'en', createdAt: now, updatedAt: now,
    }).run()
    db.insert(schedules).values({
      id: 'sched_traffic', projectId: 'proj_1', kind: 'traffic-sync', sourceId: 'src_1',
      cronExpr: '0 * * * *', timezone: 'UTC', enabled: true, providers: [], createdAt: now, updatedAt: now,
    }).run()
  })

  afterEach(() => {
    vi.useRealTimers()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  const trafficTick = () => [...cron.tasks.entries()].find(([key]) => key.startsWith('0 * * * *'))![1]

  it('starts a background sync at its offset after the cron minute, not on it', async () => {
    const scheduler = new Scheduler(db, { onRunCreated: () => {}, onTrafficSyncRequested: (name, source) => synced.push(`${name}:${source}`) }, { spreadMs: SCHEDULE_SPREAD_MS })
    scheduler.start()
    const offset = scheduleSpreadMs('proj_1', 'traffic-sync')

    trafficTick()()
    expect(synced).toEqual([])
    await vi.advanceTimersByTimeAsync(offset)
    expect(synced).toEqual(['spread:src_1'])
    scheduler.stop()
  })

  it('never drops a tick: a start still waiting at the next one runs then', async () => {
    const scheduler = new Scheduler(db, { onRunCreated: () => {}, onTrafficSyncRequested: (name, source) => synced.push(`${name}:${source}`) }, { spreadMs: SCHEDULE_SPREAD_MS })
    scheduler.start()
    trafficTick()()
    trafficTick()()
    expect(synced).toEqual(['spread:src_1'])
    await vi.advanceTimersByTimeAsync(SCHEDULE_SPREAD_MS)
    expect(synced).toEqual(['spread:src_1', 'spread:src_1'])
  })

  it('keeps a legacy combined refresh ahead of an Ads timer in the following minute', async () => {
    const now = new Date().toISOString()
    const legacy = { projectId: 'proj_1', timezone: 'UTC', createdAt: now, updatedAt: now }
    db.insert(schedules).values([
      { ...legacy, id: 'bundle', kind: 'data-refresh', cronExpr: '1 * * * *' },
      { ...legacy, id: 'ads', kind: 'ads-sync', cronExpr: '2 * * * *' },
    ]).run()
    const scheduler = new Scheduler(db, {
      onRunCreated: vi.fn(), onDataRefreshRequested: () => synced.push('combined'), onAdsSyncRequested: () => synced.push('ads'),
    }, { spreadMs: SCHEDULE_SPREAD_MS })
    scheduler.start()
    for (const minute of [1, 2]) {
      await vi.advanceTimersByTimeAsync(60_000)
      const tick = [...cron.tasks.entries()].find(([key]) => key.startsWith(`${minute} * * * *#`))![1]
      tick()
    }
    await vi.advanceTimersByTimeAsync(SCHEDULE_SPREAD_MS)
    scheduler.stop()
    expect(synced).toEqual(['combined', 'ads'])
  })

  it('cancels a waiting start when the scheduler stops', async () => {
    const scheduler = new Scheduler(db, { onRunCreated: () => {}, onTrafficSyncRequested: (name, source) => synced.push(`${name}:${source}`) }, { spreadMs: SCHEDULE_SPREAD_MS })
    scheduler.start()
    trafficTick()()
    scheduler.stop()
    await vi.advanceTimersByTimeAsync(SCHEDULE_SPREAD_MS)
    expect(synced).toEqual([])
  })

  it('keeps every occurrence of a schedule that ticks faster than the spread window', async () => {
    // A one-minute schedule with a ten-minute window: the offset is capped at
    // half the gap between ticks, so each start lands before the next tick.
    db.update(schedules).set({ cronExpr: '* * * * *' }).run()
    const scheduler = new Scheduler(db, { onRunCreated: () => {}, onTrafficSyncRequested: (name, source) => synced.push(`${name}:${source}`) }, { spreadMs: 600_000 })
    scheduler.start()
    const minuteTick = [...cron.tasks.entries()].find(([key]) => key.startsWith('* * * * *#'))![1]
    for (let minute = 0; minute < 4; minute++) {
      minuteTick()
      await vi.advanceTimersByTimeAsync(60_000)
    }
    expect(synced).toHaveLength(4)
    expect(scheduleSpreadMs('proj_1', 'traffic-sync', 30_000)).toBeLessThan(30_000)
    scheduler.stop()
  })

  it('fires on the minute when no spread is configured', () => {
    const scheduler = new Scheduler(db, { onRunCreated: () => {}, onTrafficSyncRequested: (name, source) => synced.push(`${name}:${source}`) })
    scheduler.start()
    trafficTick()()
    expect(synced).toEqual(['spread:src_1'])
    scheduler.stop()
  })
})
