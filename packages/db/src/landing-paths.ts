import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { and, asc, desc, eq, gt, inArray, isNull, lt, lte, notInArray, sql } from 'drizzle-orm'
import {
  gaLeadAttributionScopeSchema, normalizeUrlPath, URL_PATH_NORMALIZATION_VERSION,
  WEB_ANALYTICS_OTHER_LANDING_PAGES, WEB_ANALYTICS_UNKNOWN_LANDING_PAGE,
} from '@canonry/canonry-contracts'
import type { DatabaseClient } from './client.js'
import {
  dataRepairCompletions, gaAcquisitionDaily, gaAiReferrals, gaLeadEventsDaily, gaTrafficSnapshots, webAnalyticsAiReferrals,
} from './schema.js'

const tables = {
  'ga-traffic-paths': gaTrafficSnapshots,
  'ga-ai-referral-paths': gaAiReferrals,
  'ga-acquisition-paths': gaAcquisitionDaily,
  'ga-lead-event-paths': gaLeadEventsDaily,
  'web-analytics-referral-paths': webAnalyticsAiReferrals,
}
type PathRepairName = keyof typeof tables
export const landingPathRepairNames = Object.keys(tables) as readonly PathRepairName[]

// Manual repairs share a database with active writers. Hosts repair before
// accepting requests, so a larger page saves transactions during an upgrade.
const PATH_REPAIR_PAGE_SIZE = 128
export const STARTUP_REPAIR_PAGE_SIZE = 4096

export interface NormalizedPathsBackfillResult {
  examined: number
  updated: number
  unchanged: number
}

export interface PathBackfillOptions {
  projectId?: string
  /** A concurrent change left a candidate unwritten; called after its page commits. */
  onConflict?: () => void
  /** Rows read and committed per page. */
  pageSize?: number
}

// Only rows whose ingest actually computes a page key are eligible. The
// guard applies again at UPDATE in case sync changed the attribution scope.
function eligibility(name: PathRepairName) {
  if (name === 'ga-lead-event-paths') {
    return eq(gaLeadEventsDaily.attributionScope, gaLeadAttributionScopeSchema.enum['landing-page'])
  }
  if (name === 'web-analytics-referral-paths') {
    return notInArray(webAnalyticsAiReferrals.landingPage, [WEB_ANALYTICS_OTHER_LANDING_PAGES, WEB_ANALYTICS_UNKNOWN_LANDING_PAGE])
  }
  return undefined
}

export async function repairStoredPaths(
  db: DatabaseClient,
  name: PathRepairName,
  opts?: PathBackfillOptions,
): Promise<NormalizedPathsBackfillResult> {
  const table = tables[name]
  const pageSize = opts?.pageSize ?? PATH_REPAIR_PAGE_SIZE
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) throw new RangeError('Repair page size must be a positive safe integer')
  // Unary `+` keeps SQLite walking the id index for a project-scoped pass,
  // filtering as it goes, instead of sorting the project's rows for every page.
  const eligible = eligibility(name)
  const projectScope = and(eligible, opts?.projectId === undefined ? undefined : sql`+${table.projectId} = ${opts.projectId}`)
  // Do not chase new ids beyond the end of this pass while yielding to writers.
  const lastId = db.select({ id: table.id }).from(table)
    .where(projectScope).orderBy(desc(table.id)).limit(1).get()?.id
  if (lastId === undefined) return { examined: 0, updated: 0, unchanged: 0 }

  let cursor: string | undefined
  let examined = 0
  let updated = 0

  for (;;) {
    const rows = db.select({
      id: table.id,
      projectId: table.projectId,
      landingPage: table.landingPage,
      landingPageNormalized: table.landingPageNormalized,
    }).from(table).where(and(
      projectScope,
      lte(table.id, lastId),
      cursor === undefined ? undefined : gt(table.id, cursor),
    )).orderBy(asc(table.id)).limit(pageSize).all()
    examined += rows.length

    const changes = rows.flatMap(row => {
      const next = normalizeUrlPath(row.landingPage)
      return row.landingPageNormalized === next ? [] : [{ row, next }]
    })
    if (changes.length > 0) {
      // Take the write lock first: a transaction that reads before it writes
      // fails at once when another connection writes, without waiting.
      const written = db.transaction((tx) => {
        // A newer host can start a different normalization between pages.
        // Read its marker in the same SQLite snapshot as the guarded writes.
        const completed = tx.select({ version: dataRepairCompletions.version }).from(dataRepairCompletions)
          .where(inArray(dataRepairCompletions.name, [name, `${name}:started`]))
          .orderBy(desc(dataRepairCompletions.version)).get()
        if (completed && completed.version > URL_PATH_NORMALIZATION_VERSION) return 0
        let written = 0
        for (const { row, next } of changes) {
          // A concurrent sync may replace or repair a row after the page read.
          // Leave that row untouched; a later pass can inspect its new value.
          written += tx.update(table).set({ landingPageNormalized: next }).where(and(
            eligible,
            eq(table.id, row.id),
            eq(table.projectId, row.projectId),
            eq(table.landingPage, row.landingPage),
            row.landingPageNormalized === null
              ? isNull(table.landingPageNormalized)
              : eq(table.landingPageNormalized, row.landingPageNormalized),
          )).run().changes
        }
        return written
      }, { behavior: 'immediate' })
      updated += written
      if (written < changes.length) opts?.onConflict?.()
    }

    if (rows.length < pageSize) break
    cursor = rows.at(-1)!.id
    if (cursor === lastId) break
    await yieldToEventLoop()
  }

  // Unchanged means this pass did not write the examined row, including races.
  return { examined, updated, unchanged: examined - updated }
}

export async function repairLandingPathsOnStartup(
  db: DatabaseClient,
  name: PathRepairName,
): Promise<NormalizedPathsBackfillResult | null> {
  const completed = db.select({ version: dataRepairCompletions.version }).from(dataRepairCompletions)
    .where(eq(dataRepairCompletions.name, name)).get()
  if (completed && completed.version >= URL_PATH_NORMALIZATION_VERSION) return null

  // Reserve this version before reading the first page. A crashed newer
  // repair must still fence older writers until its own version retries.
  const started = { version: URL_PATH_NORMALIZATION_VERSION, completedAt: new Date().toISOString() }
  const reserved = db.insert(dataRepairCompletions).values({ name: `${name}:started`, ...started }).onConflictDoUpdate({
    target: dataRepairCompletions.name,
    set: started,
    setWhere: lte(dataRepairCompletions.version, URL_PATH_NORMALIZATION_VERSION),
  }).run()
  if (reserved.changes === 0) return null

  // Pages commit separately. A crash or failed completion write leaves this
  // version pending, so the next startup can safely repeat the idempotent pass.
  const pass = { conflicted: false }
  const result = await repairStoredPaths(db, name, {
    pageSize: STARTUP_REPAIR_PAGE_SIZE,
    onConflict: () => { pass.conflicted = true },
  })
  if (!pass.conflicted) {
    const completion = { version: URL_PATH_NORMALIZATION_VERSION, completedAt: new Date().toISOString() }
    db.insert(dataRepairCompletions).values({ name, ...completion }).onConflictDoUpdate({
      target: dataRepairCompletions.name,
      set: completion,
      setWhere: lt(dataRepairCompletions.version, URL_PATH_NORMALIZATION_VERSION),
    }).run()
  }
  return result
}
