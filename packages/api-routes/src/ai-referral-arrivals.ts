import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import type { NormalizedTrafficRequest, SocialPlatform } from '@canonry/canonry-contracts'
import { aiReferralVisitors, projects, socialReferralVisitors, trafficSources, type DatabaseClient } from '@canonry/canonry-db'
import { AI_REFERRAL_LOOKBACK_MS, findAiReferralFollowOns, findSocialReferralFollowOns, type AiReferralArrival, type SocialReferralArrival } from '@canonry/canonry-integration-traffic'
import { chunks, keyedIdentityHash } from './keyed-visitor-state.js'

type ArrivalDb = Pick<DatabaseClient, 'select' | 'insert' | 'delete'>

/**
 * When the selected sources' AI-referral hours stopped being counted by the
 * older arrival rule (`traffic_sources.ai_referral_older_count_until`), or null
 * when none holds such hours. That rule also counted a visitor's later pages,
 * assets and API calls, and hourly rows keep no visitor or referer, so those
 * hours can read high and cannot be recounted. Archived sources count: their rows
 * stay in the series.
 */
export function aiReferralOlderCountUntil(
  db: Pick<DatabaseClient, 'select'>,
  scope: { projectId: string, sourceId?: string | null },
): string | null {
  const row = db.select({ until: sql<string | null>`MAX(${trafficSources.aiReferralOlderCountUntil})` })
    .from(trafficSources)
    .where(scope.sourceId
      ? and(eq(trafficSources.projectId, scope.projectId), eq(trafficSources.id, scope.sourceId))
      : eq(trafficSources.projectId, scope.projectId))
    .get()
  return row?.until ?? null
}

/**
 * Stored arrivals outlive the lookback by a Cloudflare Queue's longest
 * retention (14 days), so a batch that waited in a Queue is still covered.
 */
const RETENTION_MS = AI_REFERRAL_LOOKBACK_MS + 14 * 24 * 60 * 60_000
/** Arrivals kept per visitor and engine, newest last. */
export const MAX_STORED_AI_REFERRAL_ARRIVALS = 50
const KEY_NAMESPACE = 'ai-referral-visitor-v1'

export interface AiReferralArrivalInput {
  projectId: string
  sourceId: string
  events: readonly NormalizedTrafficRequest[]
  /** The install secret that keys journeys. Without it, follow-ons are found within the batch only. */
  secret: string | undefined
}

export interface AiReferralArrivalPlan {
  /** AI-referral requests in this batch that are steps of an arrival already counted. */
  followOnEventIds: ReadonlySet<string>
  /** The arrivals this batch counted, by keyed visitor and engine, to store. Empty without the secret. */
  arrivals: ReadonlyMap<string, readonly AiReferralArrival[]>
}

function loadArrivals(db: ArrivalDb, scope: { projectId: string, sourceId: string }, visitors: readonly string[]): Map<string, AiReferralArrival[]> {
  const known = new Map<string, AiReferralArrival[]>()
  for (const part of chunks(visitors)) {
    const rows = db.select({ visitorKey: aiReferralVisitors.visitorKey, arrivals: aiReferralVisitors.arrivals })
      .from(aiReferralVisitors)
      .where(and(
        eq(aiReferralVisitors.projectId, scope.projectId),
        eq(aiReferralVisitors.sourceId, scope.sourceId),
        inArray(aiReferralVisitors.visitorKey, part),
      ))
      .all()
    for (const row of rows) {
      known.set(row.visitorKey, row.arrivals
        .map(arrival => ({ at: Date.parse(arrival.at), standIn: arrival.standIn }))
        .filter(arrival => Number.isFinite(arrival.at)))
    }
  }
  return known
}

/**
 * AI-referral requests in this batch that are steps of an arrival, here or in
 * a stored earlier batch, so they count as hits and not as more arrivals. A
 * visitor is a keyed hash of its IP, user agent and the engine that sent it,
 * so no address is stored and one engine's arrival never covers another's.
 * Referers on the project's canonical and owned domains are steps.
 */
export function planAiReferralArrivals(db: ArrivalDb, input: AiReferralArrivalInput): AiReferralArrivalPlan {
  const { secret } = input
  const project = db.select({ canonicalDomain: projects.canonicalDomain, ownedDomains: projects.ownedDomains })
    .from(projects).where(eq(projects.id, input.projectId)).get()
  const visitorKey = (event: NormalizedTrafficRequest, product: string): string | null => {
    const remoteIp = event.remoteIp?.trim() ?? ''
    const userAgent = event.userAgent?.trim() ?? ''
    if (!remoteIp && !userAgent) return null
    const parts = [input.projectId, input.sourceId, remoteIp, userAgent, product]
    return secret ? keyedIdentityHash(secret, KEY_NAMESPACE, parts) : JSON.stringify([KEY_NAMESPACE, ...parts])
  }
  const followOns = findAiReferralFollowOns(input.events, {
    actorKey: visitorKey,
    siteDomains: project ? [project.canonicalDomain, ...project.ownedDomains] : [],
    known: secret ? visitors => loadArrivals(db, input, visitors) : undefined,
  })
  // Without the secret the keys hold raw addresses, which are never stored.
  return { followOnEventIds: followOns.eventIds, arrivals: secret ? followOns.arrivals : new Map() }
}

/**
 * A visitor's stored and new arrivals as one list: past the retention window
 * dropped, one entry per instant (a landing seen from outside outranks a
 * stand-in), oldest first, at most `MAX_STORED_AI_REFERRAL_ARRIVALS`.
 */
export function mergeAiReferralArrivals<T extends AiReferralArrival>(
  stored: readonly T[],
  added: readonly T[],
  cutoffMs: number,
): T[] {
  const byInstant = new Map<number, T>()
  for (const arrival of [...stored, ...added]) {
    if (!Number.isFinite(arrival.at) || arrival.at < cutoffMs) continue
    const existing = byInstant.get(arrival.at)
    if (!existing || existing.standIn) byInstant.set(arrival.at, arrival)
  }
  return [...byInstant.values()].sort((a, b) => a.at - b.at).slice(-MAX_STORED_AI_REFERRAL_ARRIVALS)
}

/**
 * Add the batch's arrivals to each visitor's stored list and drop expired
 * visitors, in the batch's write transaction. The stored lists are read again
 * here, so arrivals another batch stored after this one was planned (a live
 * sync during a backfill) are kept, and an older batch only adds its arrivals.
 */
export function saveAiReferralArrivals(db: ArrivalDb, input: {
  projectId: string
  sourceId: string
  arrivals: ReadonlyMap<string, readonly AiReferralArrival[]>
  now: string
}): void {
  const cutoffMs = Date.parse(input.now) - RETENTION_MS
  const stored = loadArrivals(db, input, [...input.arrivals.keys()])
  for (const [visitorKey, added] of input.arrivals) {
    const merged = mergeAiReferralArrivals(stored.get(visitorKey) ?? [], added, cutoffMs)
    const latest = merged.at(-1)
    if (!latest) continue
    const arrivals = merged.map(arrival => ({ at: new Date(arrival.at).toISOString(), standIn: arrival.standIn }))
    const lastArrivalAt = new Date(latest.at).toISOString()
    db.insert(aiReferralVisitors)
      .values({ projectId: input.projectId, sourceId: input.sourceId, visitorKey, arrivals, lastArrivalAt, updatedAt: input.now })
      .onConflictDoUpdate({
        target: [aiReferralVisitors.projectId, aiReferralVisitors.sourceId, aiReferralVisitors.visitorKey],
        set: { arrivals, lastArrivalAt, updatedAt: input.now },
      })
      .run()
  }
  db.delete(aiReferralVisitors)
    .where(and(eq(aiReferralVisitors.sourceId, input.sourceId), lt(aiReferralVisitors.lastArrivalAt, new Date(cutoffMs).toISOString())))
    .run()
}

const SOCIAL_KEY_NAMESPACE = 'social-referral-visitor-v1'

function loadSocialArrivals(db: ArrivalDb, scope: { projectId: string, sourceId: string }, visitors: readonly string[]): Map<string, SocialReferralArrival[]> {
  const known = new Map<string, SocialReferralArrival[]>()
  for (const part of chunks(visitors)) {
    const rows = db.select({ visitorKey: socialReferralVisitors.visitorKey, arrivals: socialReferralVisitors.arrivals })
      .from(socialReferralVisitors)
      .where(and(
        eq(socialReferralVisitors.projectId, scope.projectId),
        eq(socialReferralVisitors.sourceId, scope.sourceId),
        inArray(socialReferralVisitors.visitorKey, part),
      ))
      .all()
    for (const row of rows) {
      known.set(row.visitorKey, row.arrivals
        .map(arrival => ({ ...arrival, at: Date.parse(arrival.at) }))
        .filter(arrival => Number.isFinite(arrival.at)))
    }
  }
  return known
}

/**
 * Social-referral requests in this batch that are steps of an arrival already
 * counted for the same visitor and click ID (or platform), in this batch or an earlier
 * stored batch.
 */
export function planSocialReferralArrivals(db: ArrivalDb, input: AiReferralArrivalInput): {
  platforms: ReadonlyMap<string, SocialPlatform>
  arrivals: ReadonlyMap<string, readonly SocialReferralArrival[]>
} {
  const { secret } = input
  const project = db.select({ canonicalDomain: projects.canonicalDomain, ownedDomains: projects.ownedDomains })
    .from(projects).where(eq(projects.id, input.projectId)).get()
  const visitorKey = (event: NormalizedTrafficRequest, identity: string): string | null => {
    const remoteIp = event.remoteIp?.trim() ?? ''
    const userAgent = event.userAgent?.trim() ?? ''
    if (!remoteIp && !userAgent) return null
    const parts = [input.projectId, input.sourceId, remoteIp, userAgent, identity]
    return secret ? keyedIdentityHash(secret, SOCIAL_KEY_NAMESPACE, parts) : JSON.stringify([SOCIAL_KEY_NAMESPACE, ...parts])
  }
  const followOns = findSocialReferralFollowOns(input.events, {
    actorKey: visitorKey,
    siteDomains: project ? [project.canonicalDomain, ...project.ownedDomains] : [],
    known: secret ? visitors => loadSocialArrivals(db, input, visitors) : undefined,
  })
  return { platforms: followOns.platforms, arrivals: secret ? followOns.arrivals : new Map() }
}

/** Add the batch's social-referral arrivals to each visitor's stored list and prune expired rows. */
export function saveSocialReferralArrivals(db: ArrivalDb, input: {
  projectId: string
  sourceId: string
  arrivals: ReadonlyMap<string, readonly SocialReferralArrival[]>
  now: string
}): void {
  const cutoffMs = Date.parse(input.now) - RETENTION_MS
  const stored = loadSocialArrivals(db, input, [...input.arrivals.keys()])
  for (const [visitorKey, added] of input.arrivals) {
    const merged = mergeAiReferralArrivals(stored.get(visitorKey) ?? [], added, cutoffMs)
    const latest = merged.at(-1)
    if (!latest) continue
    const arrivals = merged.map(arrival => ({ ...arrival, at: new Date(arrival.at).toISOString() }))
    const lastArrivalAt = new Date(latest.at).toISOString()
    db.insert(socialReferralVisitors)
      .values({ projectId: input.projectId, sourceId: input.sourceId, visitorKey, arrivals, lastArrivalAt, updatedAt: input.now })
      .onConflictDoUpdate({
        target: [socialReferralVisitors.projectId, socialReferralVisitors.sourceId, socialReferralVisitors.visitorKey],
        set: { arrivals, lastArrivalAt, updatedAt: input.now },
      })
      .run()
  }
  db.delete(socialReferralVisitors)
    .where(and(eq(socialReferralVisitors.sourceId, input.sourceId), lt(socialReferralVisitors.lastArrivalAt, new Date(cutoffMs).toISOString())))
    .run()
}

/** Rewind only the hours whose counts are being replaced. A visitor may span
 * both edges or disappear entirely from the fresh pull. Clear before planning
 * so a replay cannot mistake its own cached landing for an earlier arrival. */
export function clearReferralArrivals(
  tx: Pick<DatabaseClient, 'run'>, sourceId: string, start: string, end: string, now: string,
): void {
  for (const table of [aiReferralVisitors, socialReferralVisitors]) {
    tx.run(sql`
      DELETE FROM ${table} WHERE source_id = ${sourceId}
        AND last_arrival_at BETWEEN ${start} AND ${end}
        AND json_extract(arrivals, '$[0].at') >= ${start}
    `)
    tx.run(sql`
      UPDATE ${table} SET (arrivals, last_arrival_at) = (
        SELECT json_group_array(json(value)), max(json_extract(value, '$.at'))
        FROM json_each(arrivals)
        WHERE json_extract(value, '$.at') NOT BETWEEN ${start} AND ${end}
      ), updated_at = ${now}
      WHERE source_id = ${sourceId} AND last_arrival_at >= ${start}
        AND json_extract(arrivals, '$[0].at') <= ${end}
    `)
  }
}
