import { writeTrafficEventBatch } from '@canonry/canonry-api-routes'
import { describeError } from '@canonry/canonry-contracts'
import { crawlerEventsHourly, type DatabaseClient } from '@canonry/canonry-db'
import { createLogger } from '../logger.js'
import { demoRequests, HOUR_MS } from './requests.js'
import type { DemoSeedContext } from './types.js'

/** The sample traffic starts this long before the demo does. */
const HISTORY_HOURS = 30 * 24
const log = createLogger('Demo')

/** Keys the sample's visitors, who are made up. */
export const DEMO_JOURNEY_KEY_SECRET = 'public-demo-fictional-visitors'

/** The id of a demo project's sample website traffic source. */
export function demoTrafficSourceId(projectId: string): string {
  return `${projectId}-traffic`
}

const hourOf = (at: Date) => Math.floor(at.getTime() / HOUR_MS)

/**
 * Store both sample websites' traffic for the hours `[fromHour, toHour)` since
 * the epoch. The request log goes through the step that records every real
 * source, so Server traffic, Journeys and Agent requests count the same
 * requests. Recording adds to an hour's counts, so store each hour once.
 */
function recordDemoTraffic(db: DatabaseClient, context: DemoSeedContext, fromHour: number, toHour: number, at: Date): void {
  const recordedAt = at.toISOString()
  db.transaction(tx => {
    for (const project of [context.simple, context.portfolio]) {
      const stored = { projectId: project.id, sourceId: demoTrafficSourceId(project.id) }
      for (let hour = fromHour; hour < toHour; hour++) {
        tx.insert(crawlerEventsHourly).values({
          ...stored, tsHour: new Date(hour * HOUR_MS).toISOString(), botId: 'openai-gptbot', operator: 'OpenAI',
          verificationStatus: 'claimed_unverified', pathNormalized: '/', status: 200, hits: 3 + hour % 4, createdAt: recordedAt, updatedAt: recordedAt,
        }).run()
      }
      writeTrafficEventBatch({
        db, ...stored, events: demoRequests(context, project, fromHour, toHour),
        receivedAt: recordedAt, receiptTtlMs: 0, sampleLimit: 0, journeyKeySecret: DEMO_JOURNEY_KEY_SECRET,
        validateSource: () => {}, sourceUpdate: { lastSyncedAt: recordedAt, updatedAt: recordedAt },
        // An hour is stored whole or not at all, or the pages would disagree.
        onJourneyError: error => { throw error },
      })
    }
  })
}

/** The month of whole hours before the hour the demo starts in. */
export function seedDemoTraffic(db: DatabaseClient, context: DemoSeedContext): void {
  const hour = hourOf(context.now)
  recordDemoTraffic(db, context, hour - HISTORY_HOURS, hour, context.now)
}

/**
 * Keeps the sample traffic up to the hour before the clock's. The dashboard
 * reads windows that end at its own clock, so a demo that had run for a day
 * would otherwise show no traffic. Call it before each stored-data read: the
 * first read in a new hour stores the hours the clock passed. Hours already
 * stored stay as they are, also when the clock goes back. A move that fails
 * changes nothing and is logged; the read goes on with the rows already
 * stored, and the next hour tries again.
 */
export function keepDemoTrafficCurrent(db: DatabaseClient, context: DemoSeedContext): () => void {
  let triedHour = hourOf(context.now)
  let storedTo = triedHour
  return () => {
    const at = new Date()
    const hour = hourOf(at)
    if (hour === triedHour) return
    // One attempt an hour, so a fault never turns every read into a failed write.
    triedHour = hour
    if (hour <= storedTo) return
    try {
      // The sample is otherwise query-only. This runs to the end without
      // yielding, so no request can use the connection while it is off.
      db.$client.pragma('query_only = OFF')
      recordDemoTraffic(db, context, Math.max(storedTo, hour - HISTORY_HOURS), hour, at)
      storedTo = hour
    } catch (error) {
      // Nothing was written, so reads keep the rows already stored.
      log.warn('demo.traffic-move-failed', { error: describeError(error) })
    } finally {
      db.$client.pragma('query_only = ON')
    }
  }
}
