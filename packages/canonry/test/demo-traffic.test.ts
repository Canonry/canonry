import { asc, count, eq, max } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  agentJourneyEvents, aiReferralEventsHourly, aiUserFetchEventsHourly, crawlerEventsHourly, journeyVisits, projects, socialReferralEventsHourly, trafficSources,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { demoTrafficSourceId, keepDemoTrafficCurrent, seedDemoTraffic } from '../src/demo/traffic.js'
import { addLogListener, type LogEntry } from '../src/logger.js'
import { createDemoSeedContext } from '../src/demo/types.js'

const STARTED = new Date('2026-12-01T10:30:00.000Z')

/** Both demo projects (Simple and Advanced) with their traffic seeded at `startedAt`. */
function seededDemo(startedAt: Date) {
  const db = createTestDatabase()
  const context = createDemoSeedContext(startedAt)
  const createdAt = startedAt.toISOString()
  for (const project of [context.simple, context.portfolio]) {
    db.insert(projects).values({ id: project.id, name: project.name, displayName: project.displayName, canonicalDomain: project.domain, country: 'US', language: 'en', createdAt, updatedAt: createdAt }).run()
    db.insert(trafficSources).values({ id: demoTrafficSourceId(project.id), projectId: project.id, sourceType: 'cloudflare', displayName: project.displayName, status: 'connected', lastSyncedAt: createdAt, configJson: {}, createdAt, updatedAt: createdAt }).run()
  }
  seedDemoTraffic(db, context)
  return { db, context, createdAt }
}

/** All that Server traffic, Journeys and Agent requests read, each row with the time it is about. */
function storedTraffic(db: DatabaseClient) {
  return {
    crawler: db.select().from(crawlerEventsHourly).orderBy(asc(crawlerEventsHourly.projectId), asc(crawlerEventsHourly.tsHour)).all().map(row => ({ at: row.tsHour, row })),
    fetches: db.select().from(aiUserFetchEventsHourly).orderBy(asc(aiUserFetchEventsHourly.projectId), asc(aiUserFetchEventsHourly.tsHour), asc(aiUserFetchEventsHourly.pathNormalized)).all().map(row => ({ at: row.tsHour, row })),
    referrals: db.select().from(aiReferralEventsHourly).orderBy(asc(aiReferralEventsHourly.projectId), asc(aiReferralEventsHourly.tsHour), asc(aiReferralEventsHourly.landingPathNormalized)).all().map(row => ({ at: row.tsHour, row })),
    social: db.select().from(socialReferralEventsHourly).orderBy(asc(socialReferralEventsHourly.projectId), asc(socialReferralEventsHourly.tsHour)).all().map(row => ({ at: row.tsHour, row })),
    visits: db.select().from(journeyVisits).orderBy(asc(journeyVisits.projectId), asc(journeyVisits.startedAt)).all().map(row => ({ at: row.startedAt, row })),
    agentRequests: db.select().from(agentJourneyEvents).orderBy(asc(agentJourneyEvents.projectId), asc(agentJourneyEvents.ts)).all().map(row => ({ at: row.ts, row })),
  }
}
type Stored = ReturnType<typeof storedTraffic>
const each = <T>(stored: Stored, read: (rows: Array<{ at: string; row: object }>) => T) => Object.fromEntries(Object.entries(stored).map(([kind, rows]) => [kind, read(rows)]))

describe('keepDemoTrafficCurrent', () => {
  afterEach(() => { vi.useRealTimers() })

  it('stores each hour the clock passes once, as a demo started then holds it, and leaves the stored hours as they are', () => {
    const { db, context } = seededDemo(STARTED)
    const startedLater = seededDemo(new Date('2026-12-03T11:05:00.000Z'))
    db.$client.pragma('query_only = ON')
    const keep = keepDemoTrafficCurrent(db, context)
    const lastHour = () => db.select({ hour: max(crawlerEventsHourly.tsHour) }).from(crawlerEventsHourly).get()?.hour
    try {
      vi.useFakeTimers({ toFake: ['Date'] })
      const seeded = storedTraffic(db)
      for (const [time, hour] of [
        // Still the hour it started in.
        ['2026-12-01T10:50:00.000Z', '2026-12-01T09:00:00.000Z'],
        ['2026-12-03T10:45:00.000Z', '2026-12-03T09:00:00.000Z'],
        // The clock goes back an hour, passes it again, and goes on.
        ['2026-12-03T09:58:00.000Z', '2026-12-03T09:00:00.000Z'],
        ['2026-12-03T10:55:00.000Z', '2026-12-03T09:00:00.000Z'],
        ['2026-12-03T11:05:00.000Z', '2026-12-03T10:00:00.000Z'],
      ] as const) {
        vi.setSystemTime(new Date(time))
        keep()
        expect(lastHour(), time).toBe(hour)
      }
      const moved = storedTraffic(db)
      const start = '2026-12-01T10:00:00.000Z'
      expect(each(moved, rows => rows.filter(({ at }) => at < start))).toEqual(each(seeded, rows => rows))
      const sinceStart = (stored: Stored) => each(stored, rows => rows.filter(({ at }) => at >= start)
        .map(({ row }) => Object.fromEntries(Object.entries(row).filter(([key]) => !['id', 'createdAt', 'updatedAt'].includes(key)))))
      expect(sinceStart(moved)).toEqual(sinceStart(storedTraffic(startedLater.db)))
      expect(Object.values(each(moved, rows => rows.length > 0))).not.toContain(false)

      // Left alone for months, it stores the last 30 days only: 720 hours for each project.
      const rows = moved.crawler.length
      vi.setSystemTime(new Date('2027-03-03T11:05:00.000Z'))
      keep()
      expect(lastHour()).toBe('2027-03-03T10:00:00.000Z')
      expect(storedTraffic(db).crawler).toHaveLength(rows + 2 * 720)
    } finally {
      db.$client.close()
      startedLater.db.$client.close()
    }
  })

  it('leaves the sample query-only with its traffic in place when a move fails, and tries again the next hour', () => {
    const { db, context, createdAt } = seededDemo(STARTED)
    // The move fails at the second project's first visit, with all of the first project's traffic already written.
    db.$client.exec(`CREATE TEMP TRIGGER fail_move BEFORE INSERT ON journey_visits WHEN NEW.project_id = '${context.portfolio.id}' BEGIN SELECT RAISE(ABORT, 'move failed'); END`)
    db.$client.pragma('query_only = ON')
    const keep = keepDemoTrafficCurrent(db, context)
    const queryOnly = () => db.$client.pragma('query_only', { simple: true })
    const changes = () => Number((db.$client.prepare('SELECT total_changes() AS count').get() as { count: number }).count)
    const stored = () => [context.simple, context.portfolio].map(project => {
      const sourceId = demoTrafficSourceId(project.id)
      const crawler = db.select({ rows: count(), lastHour: max(crawlerEventsHourly.tsHour) }).from(crawlerEventsHourly).where(eq(crawlerEventsHourly.sourceId, sourceId)).get()
      const source = db.select({ lastSyncedAt: trafficSources.lastSyncedAt, updatedAt: trafficSources.updatedAt }).from(trafficSources).where(eq(trafficSources.id, sourceId)).get()
      return { ...crawler, synced: [source?.lastSyncedAt, source?.updatedAt] }
    })
    const logged: LogEntry[] = []
    const stopListening = addLogListener(entry => { logged.push(entry) })

    try {
      vi.useFakeTimers({ toFake: ['Date'] })
      const before = storedTraffic(db)
      vi.setSystemTime(new Date('2026-12-03T10:45:00.000Z'))
      // The read goes on with the rows already stored.
      expect(keep).not.toThrow()
      expect(queryOnly()).toBe(1)
      const seeded = { rows: 720, lastHour: '2026-12-01T09:00:00.000Z', synced: [createdAt, createdAt] }
      expect(stored()).toEqual([seeded, seeded])
      expect(storedTraffic(db)).toEqual(before)
      expect(logged.filter(entry => entry.action === 'demo.traffic-move-failed')).toEqual([expect.objectContaining({ level: 'warn', module: 'Demo' })])
      expect(JSON.stringify(logged)).toContain('move failed')

      db.$client.pragma('query_only = OFF')
      db.$client.exec('DROP TRIGGER fail_move')
      db.$client.pragma('query_only = ON')
      // The rest of the hour: one attempt an hour, so nothing moves.
      const changesBefore = changes()
      vi.setSystemTime(new Date('2026-12-03T10:55:00.000Z'))
      keep()
      expect(changes()).toBe(changesBefore)
      expect(stored()).toEqual([seeded, seeded])

      // The next hour, it stores all 49 hours since it started.
      vi.setSystemTime(new Date('2026-12-03T11:05:00.000Z'))
      keep()
      expect(queryOnly()).toBe(1)
      const moved = { rows: 769, lastHour: '2026-12-03T10:00:00.000Z', synced: ['2026-12-03T11:05:00.000Z', '2026-12-03T11:05:00.000Z'] }
      expect(stored()).toEqual([moved, moved])
      expect(logged.filter(entry => entry.action === 'demo.traffic-move-failed')).toHaveLength(1)
    } finally {
      stopListening()
      db.$client.close()
    }
  })
})
