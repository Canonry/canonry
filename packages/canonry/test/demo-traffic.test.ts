import { asc, count, eq, max } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { aiReferralEventsHourly, aiUserFetchEventsHourly, crawlerEventsHourly, projects, trafficSources } from '@canonry/canonry-db'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { demoTrafficSourceId, insertDemoTraffic, keepDemoTrafficCurrent } from '../src/demo/traffic.js'
import { addLogListener, type LogEntry } from '../src/logger.js'
import { createDemoSeedContext } from '../src/demo/types.js'

const STARTED = new Date('2026-12-01T10:30:00.000Z')

/** Both demo projects (Simple and Advanced) with their traffic seeded at STARTED. */
function seededDemo() {
  const db = createTestDatabase()
  const context = createDemoSeedContext(STARTED)
  const createdAt = STARTED.toISOString()
  for (const project of [context.simple, context.portfolio]) {
    const sourceId = demoTrafficSourceId(project.id)
    db.insert(projects).values({ id: project.id, name: project.name, displayName: project.displayName, canonicalDomain: project.domain, country: 'US', language: 'en', createdAt, updatedAt: createdAt }).run()
    db.insert(trafficSources).values({ id: sourceId, projectId: project.id, sourceType: 'cloudflare', displayName: project.displayName, status: 'active', lastSyncedAt: createdAt, configJson: {}, createdAt, updatedAt: createdAt }).run()
    insertDemoTraffic(db, project.id, sourceId, STARTED)
  }
  return { db, context, createdAt }
}

describe('keepDemoTrafficCurrent', () => {
  afterEach(() => { vi.useRealTimers() })

  it('keeps each stored hour as it is when the traffic moves, adding the hours the clock passed and dropping the ones that left the day', () => {
    const { db, context } = seededDemo()
    db.$client.pragma('query_only = ON')
    const keep = keepDemoTrafficCurrent(db, context)
    const stored = (projectId: string) => {
      const sourceId = demoTrafficSourceId(projectId)
      return {
        crawler: db.select({ tsHour: crawlerEventsHourly.tsHour, hits: crawlerEventsHourly.hits, createdAt: crawlerEventsHourly.createdAt })
          .from(crawlerEventsHourly).where(eq(crawlerEventsHourly.sourceId, sourceId)).orderBy(asc(crawlerEventsHourly.tsHour)).all(),
        fetches: db.select({ tsHour: aiUserFetchEventsHourly.tsHour, hits: aiUserFetchEventsHourly.hits, createdAt: aiUserFetchEventsHourly.createdAt })
          .from(aiUserFetchEventsHourly).where(eq(aiUserFetchEventsHourly.sourceId, sourceId)).orderBy(asc(aiUserFetchEventsHourly.tsHour)).all(),
        referrals: db.select({ tsHour: aiReferralEventsHourly.tsHour, hits: aiReferralEventsHourly.sessionsOrHits, createdAt: aiReferralEventsHourly.createdAt })
          .from(aiReferralEventsHourly).where(eq(aiReferralEventsHourly.sourceId, sourceId)).orderBy(asc(aiReferralEventsHourly.tsHour)).all(),
      }
    }
    type Stored = ReturnType<typeof stored>
    const totals = (rows: Stored) => Object.fromEntries(Object.entries(rows).map(([kind, list]) => [kind, list.reduce((sum, row) => sum + row.hits, 0)]))
    const hourly = (rows: Stored) => Object.fromEntries(Object.entries(rows).map(([kind, list]) => [kind, list.map(row => [row.tsHour, row.hits])]))

    try {
      vi.useFakeTimers({ toFake: ['Date'] })
      for (const project of [context.simple, context.portfolio]) {
        vi.setSystemTime(new Date('2026-12-03T10:45:00.000Z'))
        keep()
        const day = stored(project.id)
        expect([day.crawler.at(0)?.tsHour, day.crawler.at(-1)?.tsHour], project.id).toEqual(['2026-12-02T10:00:00.000Z', '2026-12-03T09:00:00.000Z'])
        expect(totals(day), project.id).toEqual({ crawler: 108, fetches: 36, referrals: 48 })

        vi.setSystemTime(new Date('2026-12-03T11:05:00.000Z'))
        keep()
        const next = stored(project.id)
        // The 23 hours both days share are the rows stored before, untouched.
        expect({ crawler: next.crawler.slice(0, 23), fetches: next.fetches.slice(0, 23), referrals: next.referrals.slice(0, 23) }, project.id)
          .toEqual({ crawler: day.crawler.slice(1), fetches: day.fetches.slice(1), referrals: day.referrals.slice(1) })
        // The hour the clock passed is added, with the counts of that hour
        // (epoch hour 498970: 3 + 498970 % 4 crawler hits, 1 + 498970 % 2 fetches).
        const added = { tsHour: '2026-12-03T10:00:00.000Z', createdAt: '2026-12-03T11:05:00.000Z' }
        expect([next.crawler.at(-1), next.fetches.at(-1), next.referrals.at(-1)], project.id)
          .toEqual([{ ...added, hits: 5 }, { ...added, hits: 1 }, { ...added, hits: 2 }])
        // Any 24 hours hold the same totals.
        expect(totals(next), project.id).toEqual({ crawler: 108, fetches: 36, referrals: 48 })

        // The clock goes back into the hour before: the hour it is in again
        // holds no rows, and the hour that came back into the day returns with its counts.
        vi.setSystemTime(new Date('2026-12-03T10:58:00.000Z'))
        keep()
        expect(hourly(stored(project.id)), project.id).toEqual(hourly(day))
      }
    } finally {
      db.$client.close()
    }
  })

  it('leaves the sample query-only with its traffic in place when a move fails, and tries again the next hour', () => {
    const { db, context, createdAt } = seededDemo()
    // A move fails at its first insert, after it has deleted the first source's rows.
    db.$client.exec("CREATE TEMP TRIGGER fail_move BEFORE INSERT ON crawler_events_hourly BEGIN SELECT RAISE(ABORT, 'move failed'); END")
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
      vi.setSystemTime(new Date('2026-12-03T10:45:00.000Z'))
      // The read goes on with the rows already stored.
      expect(keep).not.toThrow()
      expect(queryOnly()).toBe(1)
      const seeded = { rows: 24, lastHour: '2026-12-01T09:00:00.000Z', synced: [createdAt, createdAt] }
      expect(stored()).toEqual([seeded, seeded])
      expect(logged.filter(entry => entry.action === 'demo.traffic-move-failed')).toEqual([expect.objectContaining({ level: 'warn', module: 'Demo' })])
      expect(JSON.stringify(logged)).toContain('move failed')

      db.$client.pragma('query_only = OFF')
      db.$client.exec('DROP TRIGGER fail_move')
      db.$client.pragma('query_only = ON')
      // The rest of the hour: one attempt an hour, so nothing moves.
      const before = changes()
      vi.setSystemTime(new Date('2026-12-03T10:55:00.000Z'))
      keep()
      expect(changes()).toBe(before)
      expect(stored()).toEqual([seeded, seeded])

      // The next hour, it moves.
      vi.setSystemTime(new Date('2026-12-03T11:05:00.000Z'))
      keep()
      expect(queryOnly()).toBe(1)
      const moved = { rows: 24, lastHour: '2026-12-03T10:00:00.000Z', synced: ['2026-12-03T11:05:00.000Z', '2026-12-03T11:05:00.000Z'] }
      expect(stored()).toEqual([moved, moved])
      expect(logged.filter(entry => entry.action === 'demo.traffic-move-failed')).toHaveLength(1)
    } finally {
      stopListening()
      db.$client.close()
    }
  })
})
