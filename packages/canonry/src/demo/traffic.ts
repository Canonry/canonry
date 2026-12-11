import { and, eq, notInArray } from 'drizzle-orm'
import { describeError } from '@canonry/canonry-contracts'
import { aiReferralEventsHourly, aiUserFetchEventsHourly, crawlerEventsHourly, trafficSources, type DatabaseClient } from '@canonry/canonry-db'
import { createLogger } from '../logger.js'
import type { DemoSeedContext } from './types.js'

const HOUR_MS = 3_600_000
const log = createLogger('Demo')

/** The id of a demo project's sample website traffic source. */
export function demoTrafficSourceId(projectId: string): string {
  return `${projectId}-traffic`
}

/** The 24 whole hours before the hour `at` is in, oldest first, as hours since the epoch. */
function trafficHours(at: Date): number[] {
  const current = Math.floor(at.getTime() / HOUR_MS)
  return Array.from({ length: 24 }, (_, index) => current - 24 + index)
}

/**
 * The sample's crawler visits, AI user fetches and AI referrals: one row of
 * each for every whole hour of the 24 before the hour `at` is in. An hour's
 * counts depend only on that hour, so any 24 hours hold the same totals, and
 * an hour already stored keeps its row.
 */
export function insertDemoTraffic(db: Pick<DatabaseClient, 'insert'>, projectId: string, sourceId: string, at: Date): void {
  const createdAt = at.toISOString()
  const shared = { projectId, sourceId, createdAt, updatedAt: createdAt }
  for (const hour of trafficHours(at)) {
    const tsHour = new Date(hour * HOUR_MS).toISOString()
    db.insert(crawlerEventsHourly).values({ ...shared, tsHour, botId: 'gptbot', operator: 'openai', verificationStatus: 'claimed_unverified', pathNormalized: '/', status: 200, hits: 3 + hour % 4 }).onConflictDoNothing().run()
    db.insert(aiUserFetchEventsHourly).values({ ...shared, tsHour, botId: 'chatgpt-user', operator: 'openai', verificationStatus: 'claimed_unverified', pathNormalized: '/services/', status: 200, hits: 1 + hour % 2 }).onConflictDoNothing().run()
    db.insert(aiReferralEventsHourly).values({ ...shared, tsHour, product: 'chatgpt', operator: 'openai', sourceDomain: 'demo-answer-engine.example', evidenceType: 'referer', landingPathNormalized: '/services/', status: 200, sessionsOrHits: 2, organicSessionsOrHits: 2 }).onConflictDoNothing().run()
  }
}

/**
 * Keeps the sample traffic in the 24 whole hours before the clock's hour. The
 * dashboard reads windows that end at its own clock, so a demo that had run
 * for a day would otherwise show no traffic. Call it before each stored-data
 * read: the first read in a new hour drops the hours that left the day and
 * adds the ones the clock passed, and a stored hour keeps its row and counts.
 * A move that fails changes nothing and is logged; the read goes on with the
 * rows already stored, and the next hour tries again.
 */
export function keepDemoTrafficCurrent(db: DatabaseClient, context: DemoSeedContext): () => void {
  let hour = Math.floor(context.now.getTime() / HOUR_MS)
  return () => {
    const at = new Date()
    const current = Math.floor(at.getTime() / HOUR_MS)
    if (current === hour) return
    // One attempt an hour, so a fault never turns every read into a failed write.
    hour = current
    try {
      // The sample is otherwise query-only. This runs to the end without
      // yielding, so no request can use the connection while it is off.
      db.$client.pragma('query_only = OFF')
      // The day's hours. Any other stored hour left the day, or, after the
      // clock went back, is the clock's own hour or one after it.
      const day = trafficHours(at).map(hour => new Date(hour * HOUR_MS).toISOString())
      db.transaction(tx => {
        for (const project of [context.simple, context.portfolio]) {
          const sourceId = demoTrafficSourceId(project.id)
          tx.delete(crawlerEventsHourly).where(and(eq(crawlerEventsHourly.sourceId, sourceId), notInArray(crawlerEventsHourly.tsHour, day))).run()
          tx.delete(aiUserFetchEventsHourly).where(and(eq(aiUserFetchEventsHourly.sourceId, sourceId), notInArray(aiUserFetchEventsHourly.tsHour, day))).run()
          tx.delete(aiReferralEventsHourly).where(and(eq(aiReferralEventsHourly.sourceId, sourceId), notInArray(aiReferralEventsHourly.tsHour, day))).run()
          insertDemoTraffic(tx, project.id, sourceId, at)
          tx.update(trafficSources).set({ lastSyncedAt: at.toISOString(), updatedAt: at.toISOString() }).where(eq(trafficSources.id, sourceId)).run()
        }
      })
    } catch (error) {
      // Nothing was written, so reads keep the rows already stored.
      log.warn('demo.traffic-move-failed', { error: describeError(error) })
    } finally {
      db.$client.pragma('query_only = ON')
    }
  }
}
