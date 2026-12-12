import { and, eq, gte, inArray, lt, ne, sql } from 'drizzle-orm'
import {
  agentJourneyEvents,
  aiReferralEventsHourly,
  socialReferralEventsHourly,
  aiUserFetchEventsHourly,
  aiUserFetchLikelyFakeHourly,
  crawlerEventsHourly,
  journeyEvents,
  rawEventSamples,
  trafficLogImportHours,
  trafficSources,
  unrecognizedAgentEventsHourly,
} from '@canonry/canonry-db'
import { TrafficSourceTypes, type NormalizedTrafficRequest } from '@canonry/canonry-contracts'
import type { DatabaseClient } from '@canonry/canonry-db'
import { accessLogEventFingerprint } from '@canonry/canonry-integration-traffic'
import { chunks } from './keyed-visitor-state.js'
import type { TrafficWriteTransaction } from './traffic-event-ingest.js'

const FINGERPRINT_BYTES = 8

function fingerprintAt(sorted: Buffer, index: number): Buffer {
  return sorted.subarray(index * FINGERPRINT_BYTES, (index + 1) * FINGERPRINT_BYTES)
}

/** Whether a buffer of sorted 8-byte fingerprints holds `fingerprint`. */
export function hasLogLineFingerprint(sorted: Buffer, fingerprint: Buffer): boolean {
  let low = 0
  let high = sorted.length / FINGERPRINT_BYTES - 1
  while (low <= high) {
    const middle = (low + high) >>> 1
    const order = Buffer.compare(fingerprintAt(sorted, middle), fingerprint)
    if (order === 0) return true
    if (order < 0) low = middle + 1
    else high = middle - 1
  }
  return false
}

/** `sorted` with `added` merged in, still sorted. `added` must hold distinct values `sorted` lacks. */
export function mergeLogLineFingerprints(sorted: Buffer, added: readonly Buffer[]): Buffer {
  const incoming = [...added].sort((a, b) => Buffer.compare(a, b))
  const storedCount = sorted.length / FINGERPRINT_BYTES
  const merged = Buffer.alloc(sorted.length + incoming.length * FINGERPRINT_BYTES)
  let stored = 0
  let next = 0
  let offset = 0
  while (stored < storedCount || next < incoming.length) {
    const takeStored = next >= incoming.length
      || (stored < storedCount && Buffer.compare(fingerprintAt(sorted, stored), incoming[next]!) < 0)
    if (takeStored) {
      fingerprintAt(sorted, stored).copy(merged, offset)
      stored += 1
    } else {
      incoming[next]!.copy(merged, offset)
      next += 1
    }
    offset += FINGERPRINT_BYTES
  }
  return merged
}

const HOUR_MS = 3_600_000

/**
 * A combined log times a request to the second, and nginx when the request
 * ends, while a pulled source or a Cloudflare Worker times it to the
 * millisecond when it starts. The request a log line records can have
 * started in the second before that line.
 */
const LOG_LINE_START_ALLOWANCE_MS = 1_000

function utcHour(observedAt: string): string {
  const date = new Date(observedAt)
  date.setUTCMinutes(0, 0, 0)
  return date.toISOString()
}

/**
 * The UTC hours in which another source can have counted the request a log
 * line records: the line's own hour, and the hour before for a line in an
 * hour's first second, since the request can have started then
 * (`LOG_LINE_START_ALLOWANCE_MS`).
 */
function coverageHours(observedAt: string): string[] {
  const at = Date.parse(observedAt)
  if (!Number.isFinite(at)) return []
  const hourStart = Math.floor(at / HOUR_MS) * HOUR_MS
  const own = new Date(hourStart).toISOString()
  return at - LOG_LINE_START_ALLOWANCE_MS < hourStart ? [own, new Date(hourStart - HOUR_MS).toISOString()] : [own]
}

// Every hourly rollup a request can be counted in.
const HOURLY_ROLLUPS = [
  crawlerEventsHourly,
  aiUserFetchEventsHourly,
  aiUserFetchLikelyFakeHourly,
  aiReferralEventsHourly,
  socialReferralEventsHourly,
  unrecognizedAgentEventsHourly,
] as const

type TrafficReader = TrafficWriteTransaction | DatabaseClient

/**
 * Where a source's counting ends: its watermark (`lastSyncedAt`), or never
 * when it has none. A WordPress drain capped partway through the window it
 * reserved has committed pages past its watermark (its cursor is set) and
 * moves the watermark only once the window is drained, so it counts through
 * the window's end. Its pages come oldest first, so in the hour of its last
 * committed page the later requests are left to it unread until it is
 * activated again and drains the window.
 */
function countingEnd(source: { lastSyncedAt: string | null, lastCursor: string | null, wordpressPendingUntil: string | null }): number {
  if (source.lastSyncedAt === null) return Number.POSITIVE_INFINITY
  const watermark = Date.parse(source.lastSyncedAt)
  if (source.lastCursor === null || source.wordpressPendingUntil === null) return watermark
  const reservedEnd = Date.parse(source.wordpressPendingUntil)
  return reservedEnd > watermark ? reservedEnd : watermark
}

/**
 * For each UTC hour `events` can have been counted in (`coverageHours`) in
 * which a traffic source other than a log import (any status, archived
 * included: analytics count its rows) stored requests for the project, where
 * that source's counting ends (`countingEnd`). A log line of that hour at or
 * before then is a request the source counted; a later one it never read, as
 * when its sync stopped partway through the hour. Stored requests are hourly
 * rollups and the requests kept with their own time: journey requests (a
 * returning visitor's page views can fill an hour that has no AI rollup),
 * agent journey requests (a browser agent's actions and data calls go into no
 * rollup) and samples.
 */
export function otherSourceCoverage(tx: TrafficReader, projectId: string, events: readonly Pick<NormalizedTrafficRequest, 'observedAt'>[]): Map<string, number> {
  const coverage = new Map<string, number>()
  const others = new Map(tx.select({
    id: trafficSources.id,
    lastSyncedAt: trafficSources.lastSyncedAt,
    lastCursor: trafficSources.lastCursor,
    wordpressPendingUntil: trafficSources.wordpressPendingUntil,
  })
    .from(trafficSources)
    .where(and(eq(trafficSources.projectId, projectId), ne(trafficSources.sourceType, TrafficSourceTypes['generic-log'])))
    .all()
    .map(row => [row.id, countingEnd(row)] as const))
  if (others.size === 0) return coverage
  const hours = [...new Set(events.flatMap(event => coverageHours(event.observedAt)))].sort()
  if (hours.length === 0) return coverage
  const cover = (tsHour: string, sourceId: string) => {
    coverage.set(tsHour, Math.max(coverage.get(tsHour) ?? Number.NEGATIVE_INFINITY, others.get(sourceId)!))
  }
  for (const part of chunks(hours)) {
    for (const rollup of HOURLY_ROLLUPS) {
      const rows = tx.selectDistinct({ tsHour: rollup.tsHour, sourceId: rollup.sourceId }).from(rollup)
        .where(and(eq(rollup.projectId, projectId), inArray(rollup.tsHour, part), inArray(rollup.sourceId, [...others.keys()])))
        .all()
      for (const row of rows) cover(row.tsHour, row.sourceId)
    }
  }
  // One range read per table over the import's hours, kept to the hours it has.
  const wanted = new Set(hours)
  const rangeStart = hours[0]!
  const rangeEnd = new Date(Date.parse(hours[hours.length - 1]!) + HOUR_MS).toISOString()
  for (const table of [journeyEvents, agentJourneyEvents, rawEventSamples]) {
    const rows = tx.selectDistinct({ tsHour: sql<string>`substr(${table.ts}, 1, 13) || ':00:00.000Z'`, sourceId: table.sourceId }).from(table)
      .where(and(
        eq(table.projectId, projectId),
        inArray(table.sourceId, [...others.keys()]),
        gte(table.ts, rangeStart),
        lt(table.ts, rangeEnd),
      ))
      .all()
    for (const row of rows) if (wanted.has(row.tsHour)) cover(row.tsHour, row.sourceId)
  }
  return coverage
}

/**
 * Whether another source counted the request a log line at `observedAt`
 * records (`otherSourceCoverage`). In the line's own hour, a line at or before
 * where that source's counting ends is its own (one at the end itself is read
 * by its next sync, which starts there). In the hour before, only once that
 * source read past the line: a pulled window ends before its end, so a source
 * that stopped exactly at the hour never read a request logged then.
 */
export function countedByOtherSource(coverage: ReadonlyMap<string, number>, observedAt: string): boolean {
  const at = Date.parse(observedAt)
  const [own, before] = coverageHours(observedAt)
  const ownEnd = own === undefined ? undefined : coverage.get(own)
  if (ownEnd !== undefined && at <= ownEnd) return true
  const beforeEnd = before === undefined ? undefined : coverage.get(before)
  return beforeEnd !== undefined && at < beforeEnd
}

export interface AccessLogClaim {
  /** Events to count, in input order; their fingerprints are now in the ledger. */
  claimed: NormalizedTrafficRequest[]
  /** Events an earlier import already counted. */
  duplicates: number
  /** Events another of the project's sources already counted. */
  coveredByOtherSource: number
}

/**
 * Claim imported access-log events for a project, in the batch's write
 * transaction (`writeTrafficEventBatch` `claimEvents`). An event whose
 * fingerprint the project's ledger already holds for its UTC hour is a
 * duplicate. An event another source counted (`countedByOtherSource`) is
 * left to that source. The rest are added to the ledger and claimed.
 *
 * Each hour's ledger row also spans the first to the last request the log
 * read in that hour (`read`: every request the import read, AI evidence or
 * not, outside what another source counted), so another source that later
 * delivers requests in the hour leaves those to the log
 * (`withoutRequestsLogImportsCovered`). Rolled back with the rollups, so a
 * line is in the ledger iff it is counted.
 */
export function claimAccessLogEvents(
  tx: TrafficWriteTransaction,
  input: {
    projectId: string
    events: readonly NormalizedTrafficRequest[]
    read: readonly Pick<NormalizedTrafficRequest, 'observedAt'>[]
    coverage: ReadonlyMap<string, number>
    now: string
  },
): AccessLogClaim {
  const { projectId, coverage, now } = input
  const spans = new Map<string, { from: string, through: string }>()
  // `events` is part of `read`; both are spanned so a claimed line always is.
  for (const request of [...input.read, ...input.events]) {
    if (countedByOtherSource(coverage, request.observedAt)) continue
    const hour = utcHour(request.observedAt)
    const span = spans.get(hour)
    if (!span) spans.set(hour, { from: request.observedAt, through: request.observedAt })
    else {
      if (request.observedAt < span.from) span.from = request.observedAt
      if (request.observedAt > span.through) span.through = request.observedAt
    }
  }
  const byHour = new Map<string, Array<{ event: NormalizedTrafficRequest, fingerprint: Buffer }>>()
  for (const event of input.events) {
    const fingerprint = accessLogEventFingerprint(event.eventId)
    if (!fingerprint || !Number.isFinite(Date.parse(event.observedAt))) {
      throw new Error(`Access-log import received a request it did not read: ${event.eventId}`)
    }
    const hour = utcHour(event.observedAt)
    const entries = byHour.get(hour)
    if (entries) entries.push({ event, fingerprint })
    else byHour.set(hour, [{ event, fingerprint }])
  }

  const hours = [...new Set([...byHour.keys(), ...spans.keys()])]
  const stored = new Map<string, typeof trafficLogImportHours.$inferSelect>()
  for (const part of chunks(hours)) {
    const rows = tx.select().from(trafficLogImportHours)
      .where(and(eq(trafficLogImportHours.projectId, projectId), inArray(trafficLogImportHours.tsHour, part)))
      .all()
    for (const row of rows) stored.set(row.tsHour, row)
  }

  const claimed = new Set<NormalizedTrafficRequest>()
  let duplicates = 0
  let coveredByOtherSource = 0
  for (const hour of hours) {
    const row = stored.get(hour)
    const ledger = row?.fingerprints ?? Buffer.alloc(0)
    const added: Buffer[] = []
    for (const { event, fingerprint } of byHour.get(hour) ?? []) {
      if (hasLogLineFingerprint(ledger, fingerprint)) {
        duplicates += 1
        continue
      }
      if (countedByOtherSource(coverage, event.observedAt)) {
        coveredByOtherSource += 1
        continue
      }
      added.push(fingerprint)
      claimed.add(event)
    }
    const span = spans.get(hour)
    if (!span) continue
    const coveredFrom = row && row.coveredFrom < span.from ? row.coveredFrom : span.from
    const coveredThrough = row && row.coveredThrough > span.through ? row.coveredThrough : span.through
    if (row && added.length === 0 && coveredFrom === row.coveredFrom && coveredThrough === row.coveredThrough) continue
    const fingerprints = added.length === 0 ? ledger : mergeLogLineFingerprints(ledger, added)
    const lineCount = fingerprints.length / FINGERPRINT_BYTES
    tx.insert(trafficLogImportHours)
      .values({ projectId, tsHour: hour, fingerprints, lineCount, coveredFrom, coveredThrough, updatedAt: now })
      .onConflictDoUpdate({
        target: [trafficLogImportHours.projectId, trafficLogImportHours.tsHour],
        set: { fingerprints, lineCount, coveredFrom, coveredThrough, updatedAt: now },
      })
      .run()
  }
  return { claimed: input.events.filter(event => claimed.has(event)), duplicates, coveredByOtherSource }
}

/**
 * `events` a source delivered, less the requests a log import of the project
 * already covers: those between the first and the last request the log read
 * in their UTC hour (`claimAccessLogEvents`), compared at whole seconds, from
 * the second before the first (`LOG_LINE_START_ALLOWANCE_MS`). A source that
 * reads back over imported hours, as an activation from an older watermark, a
 * first sync's look-back, a backfill or a Queue drain of days-old messages
 * does, leaves them to the import, as an import leaves another source's
 * requests to it, so analytics count each once. An event with no readable
 * time is kept.
 */
export function withoutRequestsLogImportsCovered<T extends Pick<NormalizedTrafficRequest, 'observedAt'>>(
  db: TrafficReader,
  projectId: string,
  events: readonly T[],
): { kept: T[], left: number } {
  if (events.length === 0) return { kept: [], left: 0 }
  const seconds = events.map((event) => {
    const at = Date.parse(event.observedAt)
    return Number.isFinite(at) ? Math.floor(at / 1_000) * 1_000 : undefined
  })
  const hours = new Set<string>()
  for (const at of seconds) {
    if (at === undefined) continue
    const hourStart = Math.floor(at / HOUR_MS) * HOUR_MS
    hours.add(new Date(hourStart).toISOString())
    // A request in an hour's last second can be the next hour's first line.
    if (at + LOG_LINE_START_ALLOWANCE_MS >= hourStart + HOUR_MS) hours.add(new Date(hourStart + HOUR_MS).toISOString())
  }
  const spans = new Map<number, { from: number, through: number }>()
  for (const part of chunks([...hours])) {
    const rows = db.select({ tsHour: trafficLogImportHours.tsHour, coveredFrom: trafficLogImportHours.coveredFrom, coveredThrough: trafficLogImportHours.coveredThrough })
      .from(trafficLogImportHours)
      .where(and(eq(trafficLogImportHours.projectId, projectId), inArray(trafficLogImportHours.tsHour, part)))
      .all()
    // A Combined line may include fractional seconds. Compare its bounds on
    // the same whole seconds as the pulled requests, even across UTC hours.
    for (const row of rows) spans.set(Date.parse(row.tsHour), {
      from: Math.floor(Date.parse(row.coveredFrom) / 1_000) * 1_000,
      through: Math.floor(Date.parse(row.coveredThrough) / 1_000) * 1_000,
    })
  }
  if (spans.size === 0) return { kept: [...events], left: 0 }
  const covers = (span: { from: number, through: number } | undefined, at: number) =>
    span !== undefined && at >= span.from - LOG_LINE_START_ALLOWANCE_MS && at <= span.through
  const kept = events.filter((_, index) => {
    const at = seconds[index]
    if (at === undefined) return true
    const hourStart = Math.floor(at / HOUR_MS) * HOUR_MS
    return !covers(spans.get(hourStart), at) && !covers(spans.get(hourStart + HOUR_MS), at)
  })
  return { kept, left: events.length - kept.length }
}
