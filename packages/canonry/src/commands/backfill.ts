import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { answerIdentityChanged, backfillProjectAnswerMentions, createRunCompetitorResolver, readAnswerIdentity, readStoredGroundingSources, refreshSnapshotMentionIdentity, writeRescoredSnapshots, type AnswerIdentity, type AnswerIdentityFingerprint, type RescoredSnapshot } from '@canonry/canonry-api-routes'
import { and, asc, desc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm'
import type { GroundingSource, NormalizedQueryResult, RetrievalContract, RetrievalStatus } from '@canonry/canonry-contracts'
import { auditLog, createClient, gaAiReferrals, gaTrafficSnapshots, migrate, parseJsonColumn, projects, querySnapshots, RawEventSampleEventTypes, rawEventSamples, runs, type DatabaseClient } from '@canonry/canonry-db'
import { isCitationStateMeasured, readCitationState, computeCompetitorOverlap, notFound, countsAsMention, determineAnswerMentioned, extractRecommendedCompetitors, normalizeUrlPath, openRouterRouteModel, ProviderNames, RetrievalContracts, RunKinds } from '@canonry/canonry-contracts'
import { OPENAI_RETRIEVAL_CONTRACT, reparseStoredResult as reparseOpenAIStoredResult } from '@canonry/canonry-provider-openai'
import { reparseStoredResult as reparseClaudeStoredResult } from '@canonry/canonry-provider-claude'
import { reparseStoredResult as reparseGeminiStoredResult } from '@canonry/canonry-provider-gemini'
import { reparseStoredResult as reparsePerplexityStoredResult } from '@canonry/canonry-provider-perplexity'
import { reparseStoredResult as reparseMuseStoredResult } from '@canonry/canonry-provider-muse'
import { openrouterAdapter } from '@canonry/canonry-provider-openrouter'
import { loadConfig } from '../config.js'
import { resolveStoredApiResponse } from '../stored-answer-anchors.js'
import type { CliFormat } from '../cli-error.js'
import { CliError, EXIT_SYSTEM_ERROR, isMachineFormat } from '../cli-error.js'
import { determineCitationState } from '../citation-utils.js'
import { reclassifyStoredTraffic, type StoredTrafficReclassification } from '../traffic-reclassify.js'
import { printJson } from '../cli-output.js'

// The snapshot rescore lives in api-routes so Cloud can run it after an alias
// write; existing imports from this module keep working.
export {
  backfillProjectAnswerMentions,
  backfillProjectAnswerMentionsInChunks,
  type ProjectAnswerMentionsBackfillResult,
} from '@canonry/canonry-api-routes'

const SNAPSHOT_BATCH_SIZE = 500
// Answers read, scored and written at a time. A page of runs can hold
// thousands; the server's writers take the lock while the next chunk is scored.
const SNAPSHOT_CHUNK_SIZE = 500
// Short pages keep each write transaction brief while a server shares the database.
const PATH_REPAIR_PAGE_SIZE = 128

export async function backfillAnswerVisibilityCommand(opts?: {
  project?: string
  dryRun?: boolean
  format?: CliFormat
}): Promise<void> {
  const config = loadConfig()
  const db = createClient(config.database)
  migrate(db)

  const projectFilter = opts?.project?.trim()
  const isDryRun = opts?.dryRun === true

  const scopedProjects = projectFilter
    ? db.select().from(projects).where(eq(projects.name, projectFilter)).all()
    : db.select().from(projects).all()

  let examined = 0
  let updated = 0
  let wouldUpdate = 0
  let mentioned = 0
  let reparsed = 0
  let providerErrors = 0
  let retrievalRelabeled = 0
  let restarts = 0
  const failedProjects: Array<{ project: string; code: string; message: string; details?: Record<string, unknown> }> = []
  if (scopedProjects.length > 0) {
    const runRows = projectFilter
      ? db
        .select({ id: runs.id, projectId: runs.projectId, planVersionId: runs.measurementPlanVersionId })
        .from(runs)
        .where(and(
          eq(runs.kind, RunKinds['answer-visibility']),
          inArray(runs.projectId, scopedProjects.map(project => project.id)),
        ))
        .all()
      : db
        .select({ id: runs.id, projectId: runs.projectId, planVersionId: runs.measurementPlanVersionId })
        .from(runs)
        .where(eq(runs.kind, RunKinds['answer-visibility']))
        .all()
    const planVersionByRun = new Map(runRows.map(run => [run.id, run.planVersionId]))

    const runIdsByProject = new Map<string, string[]>()
    for (const run of runRows) {
      const existing = runIdsByProject.get(run.projectId)
      if (existing) existing.push(run.id)
      else runIdsByProject.set(run.projectId, [run.id])
    }

    for (const project of scopedProjects) {
      const runIds = runIdsByProject.get(project.id) ?? []
      if (runIds.length === 0) continue
      let counts: VisibilityCounts
      try {
        counts = backfillProjectAnswerVisibility(db, project, runIds, planVersionByRun, isDryRun)
      } catch (error) {
        if (projectFilter || !(error instanceof CliError) || !['PROJECT_NAMES_CHANGED', 'DATABASE_LOCKED'].includes(error.code)) throw error
        failedProjects.push({ project: project.name, code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) })
        continue
      }
      examined += counts.examined
      updated += counts.updated
      wouldUpdate += counts.wouldUpdate
      mentioned += counts.mentioned
      reparsed += counts.reparsed
      providerErrors += counts.providerErrors
      retrievalRelabeled += counts.retrievalRelabeled
      restarts += counts.restarts
    }
  }

  const result: Record<string, unknown> = {
    project: projectFilter ?? null,
    projects: scopedProjects.length,
    examined,
    updated,
    mentioned,
    reparsed,
    providerErrors,
    retrievalRelabeled,
    // Only when a project's names changed while it ran (`backfillProjectAnswerVisibility`).
    ...(restarts > 0 ? { restarts } : {}),
    ...(failedProjects.length > 0 ? { failedProjects } : {}),
  }
  if (isDryRun) {
    result.dryRun = true
    result.wouldUpdate = wouldUpdate
  }

  if (isMachineFormat(opts?.format)) {
    printJson(result)
    if (failedProjects.length > 0) throw incompleteAnswerVisibilityBackfill(failedProjects)
    return
  }

  console.log(`Answer visibility backfill ${failedProjects.length > 0 ? 'incomplete' : isDryRun ? 'preview' : 'complete'}.\n`)
  if (projectFilter) {
    console.log(`  Project:  ${projectFilter}`)
  }
  console.log(`  Projects: ${scopedProjects.length}`)
  console.log(`  Examined:     ${examined}`)
  if (isDryRun) {
    console.log(`  Would update: ${wouldUpdate}`)
  } else {
    console.log(`  Updated:      ${updated}`)
  }
  console.log(`  Mentioned:    ${mentioned}`)
  console.log(`  Reparsed:     ${reparsed}`)
  console.log(`  Errors:       ${providerErrors}`)
  console.log(`  Relabeled:    ${retrievalRelabeled} (OpenAI retrieval contract)`)
  if (restarts > 0) console.log(`  Restarts:     ${restarts} (project names changed while it ran)`)
  if (isDryRun) {
    console.log(`\nNo DB writes performed. Re-run without --dry-run to apply.`)
  }
  if (failedProjects.length > 0) throw incompleteAnswerVisibilityBackfill(failedProjects)
}

function incompleteAnswerVisibilityBackfill(failedProjects: Array<{ project: string; code: string; message: string }>): CliError {
  return new CliError({
    code: 'BACKFILL_INCOMPLETE',
    message: `Answer visibility backfill could not finish ${failedProjects.length} project(s). Other projects finished; the printed counts cover those projects. Retry the failed projects once their names settle or the database lock is free.`,
    details: { failedProjects },
    exitCode: EXIT_SYSTEM_ERROR,
  })
}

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

type StoredPathTable = typeof gaTrafficSnapshots | typeof gaAiReferrals

/**
 * Repair missing and stale `ga_traffic_snapshots.landing_page_normalized`
 * values in bounded pages, using the caller's database. Each page commits
 * before yielding; completed pages remain repaired if a later page fails.
 *
 * Used by both the CLI command (`canonry backfill normalized-paths`) and
 * the server startup path (`canonry serve` runs it post-migrate so users
 * never need to remember the manual command after upgrading).
 *
 * Read queries `GROUP BY COALESCE(landing_page_normalized, landing_page)`,
 * but COALESCE only collapses legacy rows whose raw path already equals
 * the canonical form. Click-ID-fragmented variants (e.g. `/?fbclid=A` vs
 * `/?fbclid=B`) only collapse after this backfill runs.
 */
export function backfillNormalizedPaths(
  db: ReturnType<typeof createClient>,
  opts?: PathBackfillOptions,
): Promise<NormalizedPathsBackfillResult> {
  return repairStoredPaths(db, gaTrafficSnapshots, opts)
}

async function repairStoredPaths(
  db: ReturnType<typeof createClient>,
  table: StoredPathTable,
  opts?: PathBackfillOptions,
): Promise<NormalizedPathsBackfillResult> {
  const pageSize = opts?.pageSize ?? PATH_REPAIR_PAGE_SIZE
  // Unary `+` keeps SQLite walking the id index for a project-scoped pass,
  // filtering as it goes, instead of sorting the project's rows for every page.
  const projectScope = opts?.projectId ? sql`+${table.projectId} = ${opts.projectId}` : undefined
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
      return next === null || row.landingPageNormalized === next ? [] : [{ row, next }]
    })
    if (changes.length > 0) {
      const written = db.transaction((tx) => {
        let written = 0
        for (const { row, next } of changes) {
          // A concurrent sync may replace or repair a row after the page read.
          // Leave that row untouched; a later pass can inspect its new value.
          written += tx.update(table).set({ landingPageNormalized: next }).where(and(
            eq(table.id, row.id),
            eq(table.projectId, row.projectId),
            eq(table.landingPage, row.landingPage),
            row.landingPageNormalized === null
              ? isNull(table.landingPageNormalized)
              : eq(table.landingPageNormalized, row.landingPageNormalized),
          )).run().changes
        }
        return written
      })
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

/**
 * CLI entrypoint. Loads config, opens the DB, runs migrations, calls the
 * bounded repair, and prints a human or JSON summary.
 */
export async function backfillNormalizedPathsCommand(opts?: {
  project?: string
  format?: CliFormat
}): Promise<void> {
  const config = loadConfig()
  const db = createClient(config.database)
  migrate(db)

  const projectFilter = opts?.project?.trim()
  let projectId: string | undefined
  if (projectFilter) {
    const project = db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.name, projectFilter))
      .get()
    if (!project) {
      const result = {
        project: projectFilter,
        examined: 0,
        updated: 0,
        unchanged: 0,
      }
      if (isMachineFormat(opts?.format)) {
        printJson(result)
        return
      }
      console.log(`Backfill normalized-paths: project "${projectFilter}" not found.`)
      return
    }
    projectId = project.id
  }

  const { examined, updated, unchanged } = await backfillNormalizedPaths(db, { projectId })

  const result = {
    project: projectFilter ?? null,
    examined,
    updated,
    unchanged,
  }

  if (isMachineFormat(opts?.format)) {
    printJson(result)
    return
  }

  console.log('Normalized-path backfill complete.\n')
  if (projectFilter) console.log(`  Project:   ${projectFilter}`)
  console.log(`  Examined:  ${examined}`)
  console.log(`  Updated:   ${updated}`)
  console.log(`  Unchanged: ${unchanged}`)
}

/**
 * Repair missing and stale `ga_ai_referrals.landing_page_normalized` values
 * with the same bounded pages as `backfillNormalizedPaths`. The AI referral
 * table gained landing-page columns in v46. Idempotent.
 *
 * Used by both the CLI command (`canonry backfill ai-referral-paths`) and
 * the server startup path (`canonry serve` runs it post-migrate so legacy
 * rows surface in the dashboard's landing-page panel without a re-sync).
 */
export function backfillAiReferralPaths(
  db: ReturnType<typeof createClient>,
  opts?: PathBackfillOptions,
): Promise<NormalizedPathsBackfillResult> {
  return repairStoredPaths(db, gaAiReferrals, opts)
}

export async function backfillAiReferralPathsCommand(opts?: {
  project?: string
  format?: CliFormat
}): Promise<void> {
  const config = loadConfig()
  const db = createClient(config.database)
  migrate(db)

  const projectFilter = opts?.project?.trim()
  let projectId: string | undefined
  if (projectFilter) {
    const project = db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.name, projectFilter))
      .get()
    if (!project) {
      const result = {
        project: projectFilter,
        examined: 0,
        updated: 0,
        unchanged: 0,
      }
      if (isMachineFormat(opts?.format)) {
        printJson(result)
        return
      }
      console.log(`Backfill ai-referral-paths: project "${projectFilter}" not found.`)
      return
    }
    projectId = project.id
  }

  const { examined, updated, unchanged } = await backfillAiReferralPaths(db, { projectId })

  const result = {
    project: projectFilter ?? null,
    examined,
    updated,
    unchanged,
  }

  if (isMachineFormat(opts?.format)) {
    printJson(result)
    return
  }

  console.log('AI referral landing-page backfill complete.\n')
  if (projectFilter) console.log(`  Project:   ${projectFilter}`)
  console.log(`  Examined:  ${examined}`)
  console.log(`  Updated:   ${updated}`)
  console.log(`  Unchanged: ${unchanged}`)
}

/**
 * Lighter sibling of `backfillAnswerVisibilityCommand` — recomputes only the
 * three fields affected by the brand-token matching fix (`answerMentioned`,
 * `competitorOverlap`, `recommendedCompetitors`) using the snapshot's stored
 * `answerText` + `citedDomains` and the `groundingSources` already cached in
 * the `rawResponse` envelope. No provider-specific reparse, so it covers
 * snapshots from providers without a reparse adapter (cdp, local, ...) and
 * is fast enough to re-run after any future matching-logic change.
 *
 * Does not touch `citationState`, `citedDomains`, or `rawResponse` — those
 * are computed by domain-to-domain matching, which this PR did not change.
 */
export async function backfillAnswerMentionsCommand(opts?: {
  project?: string
  dryRun?: boolean
  format?: CliFormat
}): Promise<void> {
  const config = loadConfig()
  const db = createClient(config.database)
  migrate(db)

  const projectFilter = opts?.project?.trim()
  const isDryRun = opts?.dryRun === true

  const scopedProjects = projectFilter
    ? db.select().from(projects).where(eq(projects.name, projectFilter)).all()
    : db.select().from(projects).all()

  let examined = 0
  let updated = 0
  let wouldUpdate = 0
  let mentioned = 0

  for (const project of scopedProjects) {
    const result = backfillProjectAnswerMentions(db, project.id, { dryRun: isDryRun })
    examined += result.examined
    updated += result.updated
    wouldUpdate += result.wouldUpdate ?? 0
    mentioned += result.mentioned
  }

  const result: Record<string, unknown> = {
    project: projectFilter ?? null,
    projects: scopedProjects.length,
    examined,
    updated,
    mentioned,
  }
  if (isDryRun) {
    result.dryRun = true
    result.wouldUpdate = wouldUpdate
  }

  if (isMachineFormat(opts?.format)) {
    printJson(result)
    return
  }

  console.log(`Answer mentions backfill ${isDryRun ? 'preview' : 'complete'}.\n`)
  if (projectFilter) console.log(`  Project:      ${projectFilter}`)
  console.log(`  Projects:     ${scopedProjects.length}`)
  console.log(`  Examined:     ${examined}`)
  if (isDryRun) {
    console.log(`  Would update: ${wouldUpdate}`)
  } else {
    console.log(`  Updated:      ${updated}`)
  }
  console.log(`  Mentioned:    ${mentioned}`)
  if (isDryRun) {
    console.log(`\nNo DB writes performed. Re-run without --dry-run to apply.`)
  }
}

export async function backfillInsightsCommand(
  project: string,
  opts?: { fromRun?: string; toRun?: string; since?: string; dryRun?: boolean; format?: CliFormat },
): Promise<void> {
  // Lazy-load the intelligence graph so `backfill answer-visibility` can run and be
  // tested without pulling in the optional insights dependency chain.
  const { IntelligenceService } = await import('../intelligence-service.js')
  const config = loadConfig()
  const db = createClient(config.database)
  migrate(db)

  const service = new IntelligenceService(db)
  const isJson = isMachineFormat(opts?.format)
  const isDryRun = opts?.dryRun === true

  if (!isJson) {
    const scope = opts?.since ? ` (since ${opts.since})` : ''
    const mode = isDryRun ? ' [DRY RUN — no writes]' : ''
    process.stderr.write(`Backfilling insights for "${project}"${scope}${mode}...\n`)
  }

  const result = service.backfill(project, {
    fromRunId: opts?.fromRun,
    toRunId: opts?.toRun,
    since: opts?.since,
    dryRun: isDryRun,
  }, (info) => {
    if (!isJson) {
      process.stderr.write(`  [${info.index}/${info.total}] ${info.runId} — ${info.insights} insights\n`)
    }
  })

  const output: Record<string, unknown> = {
    project,
    processed: result.processed,
    skipped: result.skipped,
    totalInsights: result.totalInsights,
  }
  if (result.dryRun) {
    output.dryRun = true
    output.delta = result.delta
  }

  if (isJson) {
    printJson(output)
    return
  }

  console.log(`\nBackfill ${isDryRun ? 'preview' : 'complete'}.`)
  console.log(`  Processed: ${result.processed}`)
  console.log(`  Skipped:   ${result.skipped}`)
  console.log(`  Insights:  ${result.totalInsights}`)
  if (result.delta) {
    console.log(`  Delta:     -${result.delta.wouldDelete} existing  +${result.delta.wouldCreate} new  (net ${result.delta.netChange >= 0 ? '+' : ''}${result.delta.netChange})`)
    console.log(`             No DB writes performed. Re-run without --dry-run to apply.`)
  }
}

// ============================================================================
// Snapshot attribution backfill
//
// `query_text` was added to `query_snapshots` in 2026-04-08; rows inserted
// before that have NULL `query_text`. When the operator later runs
// `query replace` / `query remove`, the FK is `ON DELETE SET NULL` so
// `query_id` goes to NULL too — and pre-April snapshots end up with both
// fields NULL. The timeline endpoint can't attribute them to any current
// query, so dashboards show "limited history" even though the snapshot
// data exists.
//
// This command recovers attribution by:
//   1. Replaying the project's audit_log to reconstruct the active query
//      set at each historical run's `created_at`.
//   2. For each run with orphan snapshots: position-matching snapshots
//      (sorted by created_at within (run × provider)) to the active
//      queries when counts align (snap_count == query_count).
//   3. When counts mismatch (some queries failed mid-run), content-matching
//      via keyword overlap: tokens from each candidate query are scored
//      against the snapshot's first 200 chars of `answer_text`, and the
//      best-scoring query (above a minimum threshold) is chosen.
//   4. Writing `query_text` on every recovered snapshot in a transaction.
//
// Dry-run mode shows the planned attribution without writing.
// ============================================================================

interface SnapshotAttributionResult {
  project: string
  examinedRuns: number
  orphanSnapshots: number
  recoveredByPosition: number
  recoveredByContent: number
  unrecovered: number
  dryRun: boolean
  perRun: Array<{
    runId: string
    runCreatedAt: string
    activeQueryCount: number
    orphanSnaps: number
    recoveredPosition: number
    recoveredContent: number
    unrecovered: number
  }>
}

interface ActiveQueryEntry {
  text: string
  addedAt: string
  deletedAt: string | null
}

/**
 * Replay the project's audit log into an ordered list of query lifetimes.
 * Each entry is {text, addedAt, deletedAt|null}; a query was active at
 * time t iff `addedAt <= t < (deletedAt ?? +Inf)`.
 *
 * Handles four event kinds emitted by the queries routes:
 *   - keywords.appended / queries.appended → push new entry
 *   - keywords.deleted / queries.deleted   → mark latest matching entry as deleted
 *   - queries.replaced                     → mark all currently-active as deleted, then push new
 */
export function replayQueryAuditLog(events: Array<{ createdAt: string; action: string; diff: string | null }>): ActiveQueryEntry[] {
  const active: ActiveQueryEntry[] = []
  for (const ev of events) {
    let diff: Record<string, unknown>
    try {
      diff = ev.diff ? JSON.parse(ev.diff) as Record<string, unknown> : {}
    } catch {
      continue
    }
    if (ev.action === 'keywords.appended' || ev.action === 'queries.appended') {
      const added = Array.isArray(diff.added) ? diff.added as string[] : []
      for (const q of added) {
        active.push({ text: q, addedAt: ev.createdAt, deletedAt: null })
      }
    } else if (ev.action === 'keywords.deleted' || ev.action === 'queries.deleted') {
      const deleted = Array.isArray(diff.deleted) ? diff.deleted as string[] : []
      for (const q of deleted) {
        // Mark the most recent still-active entry with this text as deleted.
        for (let i = active.length - 1; i >= 0; i--) {
          if (active[i]!.text === q && active[i]!.deletedAt === null) {
            active[i]!.deletedAt = ev.createdAt
            break
          }
        }
      }
    } else if (ev.action === 'queries.replaced') {
      const newSet = Array.isArray(diff.queries) ? diff.queries as string[] : []
      for (const e of active) {
        if (e.deletedAt === null) e.deletedAt = ev.createdAt
      }
      for (const q of newSet) {
        active.push({ text: q, addedAt: ev.createdAt, deletedAt: null })
      }
    }
  }
  return active
}

/**
 * Queries active at time t, in insertion order. Insertion order matters
 * because the job runner sweeps queries in DB order — so the i-th snapshot
 * per provider in a run corresponds to the i-th active query.
 */
export function activeQueriesAt(history: ActiveQueryEntry[], t: string): string[] {
  return history
    .filter(e => e.addedAt <= t && (e.deletedAt === null || e.deletedAt > t))
    .map(e => e.text)
}

const CONTENT_MATCH_STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'is', 'are', 'was', 'were', 'be',
  'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will',
  'would', 'could', 'should', 'may', 'might', 'can', 'this', 'that',
  'these', 'those', 'i', 'you', 'he', 'she', 'it', 'we', 'they', 'what',
  'which', 'who', 'how', 'why', 'when', 'where', 'with', 'for', 'from',
  'of', 'in', 'on', 'at', 'to', 'by', 'as', 'best', 'most',
])

function tokenizeForMatch(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length >= 3 && !CONTENT_MATCH_STOPWORDS.has(t))
}

/**
 * Score how well a query text matches a snapshot's answer text by
 * counting *distinguishing-token* coverage. Returns a value in [0, 1]
 * representing the fraction of the query's meaningful tokens that
 * appear in the answer head.
 *
 * "Distinguishing" matters because a roof-coating project's query set shares
 * heavy vocabulary ("commercial", "roof", "coating" appear in nearly
 * every query). A pure raw-count metric would tie multiple queries
 * for the same answer. We instead require coverage of EVERY query
 * token — so "polyurea roof coating Florida" can't match a snapshot
 * about Michigan, because "florida" wouldn't appear in the head.
 */
function contentMatchScore(queryText: string, answerText: string): number {
  const queryTokens = [...new Set(tokenizeForMatch(queryText))]
  if (queryTokens.length === 0) return 0
  const answerHead = answerText.slice(0, 300).toLowerCase()
  const hit = queryTokens.filter(t => answerHead.includes(t)).length
  return hit / queryTokens.length
}

export async function backfillSnapshotAttributionCommand(opts: {
  project: string
  dryRun?: boolean
  format?: CliFormat
}): Promise<void> {
  const config = loadConfig()
  const db = createClient(config.database)
  migrate(db)

  const project = db.select().from(projects).where(eq(projects.name, opts.project)).get()
  if (!project) {
    throw notFound('Project', opts.project)
  }

  const isJson = isMachineFormat(opts.format)
  const isDryRun = opts.dryRun === true

  if (!isJson) {
    const mode = isDryRun ? ' [DRY RUN — no writes]' : ''
    process.stderr.write(`Recovering orphan snapshot attribution for "${project.name}"${mode}...\n`)
  }

  // Replay audit log → query lifetimes.
  const events = db
    .select({ createdAt: auditLog.createdAt, action: auditLog.action, diff: auditLog.diff })
    .from(auditLog)
    .where(and(
      eq(auditLog.projectId, project.id),
      inArray(auditLog.action, ['keywords.appended', 'keywords.deleted', 'queries.appended', 'queries.deleted', 'queries.replaced']),
    ))
    .orderBy(auditLog.createdAt)
    .all()
  const history = replayQueryAuditLog(events)

  // Find runs with at least one orphan snapshot (query_id IS NULL AND
  // query_text IS NULL — fully detached, can't display).
  const orphanRuns = db
    .select({
      runId: runs.id,
      createdAt: runs.createdAt,
      location: runs.location,
    })
    .from(runs)
    .innerJoin(querySnapshots, eq(querySnapshots.runId, runs.id))
    .where(and(
      eq(runs.projectId, project.id),
      isNull(querySnapshots.queryId),
      isNull(querySnapshots.queryText),
    ))
    .groupBy(runs.id)
    .orderBy(runs.createdAt)
    .all()

  const result: SnapshotAttributionResult = {
    project: project.name,
    examinedRuns: orphanRuns.length,
    orphanSnapshots: 0,
    recoveredByPosition: 0,
    recoveredByContent: 0,
    unrecovered: 0,
    dryRun: isDryRun,
    perRun: [],
  }

  // For each orphan run, pair its snapshots with the queries active at
  // that run's timestamp.
  const updates: Array<{ id: string; queryText: string }> = []

  for (const run of orphanRuns) {
    const activeAt = activeQueriesAt(history, run.createdAt)
    const orphanSnaps = db
      .select({
        id: querySnapshots.id,
        provider: querySnapshots.provider,
        createdAt: querySnapshots.createdAt,
        answerText: querySnapshots.answerText,
      })
      .from(querySnapshots)
      .where(and(
        eq(querySnapshots.runId, run.runId),
        isNull(querySnapshots.queryId),
        isNull(querySnapshots.queryText),
      ))
      .orderBy(querySnapshots.provider, querySnapshots.createdAt)
      .all()

    // Group by provider
    const byProvider = new Map<string, typeof orphanSnaps>()
    for (const s of orphanSnaps) {
      const arr = byProvider.get(s.provider)
      if (arr) arr.push(s)
      else byProvider.set(s.provider, [s])
    }

    let runPosition = 0
    let runContent = 0
    let runUnrecovered = 0

    for (const [, snaps] of byProvider) {
      if (snaps.length === activeAt.length) {
        // Clean 1:1 position match. The provider swept every query
        // successfully and the snapshots are in query-insertion order.
        for (let i = 0; i < snaps.length; i++) {
          updates.push({ id: snaps[i]!.id, queryText: activeAt[i]! })
          runPosition++
        }
      } else if (snaps.length < activeAt.length) {
        // Some queries failed for this provider. Walk both lists in
        // parallel: for each snapshot, find the next active query whose
        // tokens appear in the snapshot's answer head, then advance both.
        // Candidates without a content match get skipped (those are the
        // queries that failed for this provider — usually region-tagged
        // variants that hit the provider's safety filter). This is much
        // more accurate than pure best-match because it respects the
        // job-runner's insertion ordering: any candidate that matches
        // FROM the current position forward, with a meaningful score,
        // is preferred over a "globally best" match later in the list.
        // Walk both lists in parallel. For each snapshot, find the
        // first candidate (from current position forward, capped by
        // LOOKAHEAD) where EVERY query token appears in the answer
        // head. Full coverage is strict on purpose: it eliminates
        // false-positive attribution between queries that share most
        // tokens (e.g. "X Florida" vs "X Michigan" — the location
        // token must be present, so a Michigan snapshot can't be
        // attributed to a Florida query).
        //
        // Trade-off: some snapshots stay unrecovered when the LLM's
        // answer paraphrased away a query token. That's an acceptable
        // loss — better than mis-tagging the historical record.
        const LOOKAHEAD_LIMIT = 5
        let cidx = 0
        for (const snap of snaps) {
          const answerText = snap.answerText ?? ''
          let matchedIdx = -1
          for (let i = cidx; i < Math.min(activeAt.length, cidx + LOOKAHEAD_LIMIT); i++) {
            if (contentMatchScore(activeAt[i]!, answerText) >= 1.0) {
              matchedIdx = i
              break
            }
          }
          if (matchedIdx >= 0) {
            updates.push({ id: snap.id, queryText: activeAt[matchedIdx]! })
            runContent++
            cidx = matchedIdx + 1
          } else {
            runUnrecovered++
          }
        }
      } else {
        // snaps.length > activeAt.length — shouldn't happen (more snaps
        // than queries means we missed a query event in the audit log).
        // Skip safely; report as unrecovered.
        runUnrecovered += snaps.length
      }
    }

    result.orphanSnapshots += orphanSnaps.length
    result.recoveredByPosition += runPosition
    result.recoveredByContent += runContent
    result.unrecovered += runUnrecovered
    result.perRun.push({
      runId: run.runId,
      runCreatedAt: run.createdAt,
      activeQueryCount: activeAt.length,
      orphanSnaps: orphanSnaps.length,
      recoveredPosition: runPosition,
      recoveredContent: runContent,
      unrecovered: runUnrecovered,
    })

    if (!isJson) {
      process.stderr.write(
        `  ${run.createdAt} loc=${run.location ?? '-'} → ${orphanSnaps.length} orphan; `
        + `${runPosition} position-matched, ${runContent} content-matched, ${runUnrecovered} unrecovered\n`,
      )
    }
  }

  // Apply updates in a single transaction (or skip if dry-run).
  if (!isDryRun && updates.length > 0) {
    db.transaction((tx) => {
      for (const u of updates) {
        tx.update(querySnapshots).set({ queryText: u.queryText }).where(eq(querySnapshots.id, u.id)).run()
      }
    })
  }

  if (isJson) {
    printJson(result)
    return
  }

  console.log(`\nSnapshot attribution ${isDryRun ? 'preview' : 'recovery'} complete.`)
  console.log(`  Examined runs:        ${result.examinedRuns}`)
  console.log(`  Orphan snapshots:     ${result.orphanSnapshots}`)
  console.log(`  Position-matched:     ${result.recoveredByPosition}`)
  console.log(`  Content-matched:      ${result.recoveredByContent}`)
  console.log(`  Unrecovered:          ${result.unrecovered}`)
  if (isDryRun) {
    console.log(`\nNo DB writes performed. Re-run without --dry-run to apply.`)
  }
}

type ReparsedProviderSnapshot = {
  answerText: string
  citedDomains: string[]
  groundingSources: GroundingSource[]
  searchQueries: string[]
  /** Set by adapters that detect retrieval (OpenAI, Claude). */
  retrievalStatus?: RetrievalStatus
  providerError?: string
}

/**
 * Correct the retrieval contract on OpenAI rows labelled `native-auto-v1`.
 *
 * That label was never true for OpenAI. Every published release sent tracked
 * queries with `tool_choice: "required"` and `web_search` as the only tool, and
 * every release that recorded a contract (4.139.0 through 5.19.0) built the
 * identical request: verbatim query, no instructions, forced search. So these
 * rows were produced under `search-required-v1`; relabelling them states a fact
 * about the request, not an assumption. Left alone, they would show a contract
 * change at the upgrade where the method never changed.
 *
 * Deliberately narrow:
 * - Only `native-auto-v1` becomes the current OpenAI contract. A row already on
 *   a recorded OpenAI contract is never moved, so a future contract change
 *   cannot relabel history.
 * - NULL rows predate the field and stay NULL. Early releases wrapped the query
 *   in a search prompt, so those rows were not all built one way, and no row
 *   says which release wrote it.
 * - The status is re-derived from the stored response, since the adapter
 *   recorded `unknown` rather than observing. Without a stored response the
 *   status is left as recorded; the contract still holds, being a declaration.
 */
function correctStoredOpenAIRetrieval(
  snapshot: { provider: string; retrievalContract: RetrievalContract | null },
  reparsed: ReparsedProviderSnapshot | null,
): { retrievalContract: RetrievalContract; retrievalStatus?: RetrievalStatus } | null {
  if (snapshot.provider !== ProviderNames.openai) return null
  if (snapshot.retrievalContract !== RetrievalContracts['native-auto-v1']) return null
  return {
    retrievalContract: OPENAI_RETRIEVAL_CONTRACT,
    ...(reparsed?.retrievalStatus === undefined ? {} : { retrievalStatus: reparsed.retrievalStatus }),
  }
}

/**
 * Most times one project's answer-visibility pass starts over because the
 * names it scores with changed, as in `backfillProjectAnswerMentionsInChunks`.
 * Another change stops the command (`projectNamesChanged`): the server
 * rescores the answers when the names change, so a chunk scored before that
 * and written after it keeps the replaced names, and only a new pass mends it.
 */
const VISIBILITY_MAX_RESTARTS = 3

/** The names changed once more than `VISIBILITY_MAX_RESTARTS` lets the pass start over for. */
function projectNamesChanged(projectName: string, isDryRun: boolean): CliError {
  const changes = VISIBILITY_MAX_RESTARTS + 1
  return new CliError({
    code: 'PROJECT_NAMES_CHANGED',
    message: isDryRun
      ? `The brand names, domains or competitors of project "${projectName}" changed ${changes} times while the preview ran, so its counts mix old and new names. Nothing was written. Run it again once they stop changing.`
      : `The brand names, domains or competitors of project "${projectName}" changed ${changes} times while the backfill ran, so it may have written answers scored with names replaced since. Run the backfill again once they stop changing.`,
    details: { project: projectName, restarts: VISIBILITY_MAX_RESTARTS },
    exitCode: EXIT_SYSTEM_ERROR,
  })
}

/**
 * Tries at writing one chunk while another process (the server) holds the
 * database write lock. Each try waits out the connection's `busy_timeout`
 * (5 s) before SQLite gives up, and the chunk is read and scored again
 * before the next, so one chunk waits about 20 s before the command stops.
 * When the names change meanwhile, the pass starts over and the chunk's
 * tries with it: at most about 65 s over `VISIBILITY_MAX_RESTARTS` restarts.
 */
const CHUNK_WRITE_TRIES = 4

/** What one reading of a project's identity scores its answers with. */
interface AnswerScoring {
  fingerprint: AnswerIdentityFingerprint
  ownedUrlPrefixes: string[]
  projectDomains: string[]
  projectBrandNames: string[]
  competitorsForRun: ReturnType<typeof createRunCompetitorResolver>
}

function answerScoring(db: DatabaseClient, identity: AnswerIdentity): AnswerScoring {
  return {
    fingerprint: identity.fingerprint,
    ownedUrlPrefixes: identity.ownedUrlPrefixes,
    projectDomains: identity.projectDomains,
    projectBrandNames: identity.projectBrandNames,
    // Curated and auto-detected competitor aliases score the recomputed
    // overlap and named competitors the same way a new sweep does.
    competitorsForRun: createRunCompetitorResolver(db, identity.competitors, identity.marketNames),
  }
}

function visibilityIdentityChanged(scoring: AnswerScoring, current: AnswerIdentity): boolean {
  return answerIdentityChanged(scoring.fingerprint, current.fingerprint)
    || !isDeepStrictEqual(scoring.ownedUrlPrefixes, current.ownedUrlPrefixes)
}

interface VisibilityCounts {
  examined: number
  updated: number
  wouldUpdate: number
  mentioned: number
  reparsed: number
  providerErrors: number
  retrievalRelabeled: number
  restarts: number
}

/**
 * Rescores one project's answer-visibility answers a chunk at a time
 * (`snapshotIdChunks`). The server runs in another process and can change
 * the names or owned URL prefixes between chunks or while one is scored. The
 * identity is read again before every chunk after the first and inside each
 * chunk's write transaction (`readAnswerIdentity`). A stale chunk rolls back
 * and the pass starts over with the new rules, so earlier committed chunks
 * are rescored too. A preview checks again after its final chunk instead.
 * A change after `VISIBILITY_MAX_RESTARTS`
 * restarts stops the command with `PROJECT_NAMES_CHANGED` (exit 2).
 *
 * A chunk whose write finds the write lock still taken once `busy_timeout`
 * runs out is read again (after the identity), scored and written, up to
 * `CHUNK_WRITE_TRIES` tries in all. Then the command stops with
 * `DATABASE_LOCKED` (exit 2); the chunks written before it stay written.
 *
 * The counts are the last pass's, except writes: `updated` counts every one
 * (an answer written in two passes counts twice), and a run counts a relabel
 * when it writes it, since a later pass reads it relabeled.
 */
function backfillProjectAnswerVisibility(
  db: DatabaseClient,
  project: { id: string; name: string },
  runIds: readonly string[],
  planVersionByRun: ReadonlyMap<string, string | null>,
  isDryRun: boolean,
): VisibilityCounts {
  const counts: VisibilityCounts = { examined: 0, updated: 0, wouldUpdate: 0, mentioned: 0, reparsed: 0, providerErrors: 0, retrievalRelabeled: 0, restarts: 0 }
  const initial = readAnswerIdentity(db, project.id)
  if (!initial) return counts
  // A restart may keep an answer cited but credit a different URL. Only
  // revisit attribution that this invocation actually committed.
  const committedCitations = new Set<string>()
  let scoring = answerScoring(db, initial)
  /** Whether the identity changed since `scoring` was read, which then scores with the new one; null once the project is gone. */
  const identityChanged = (): boolean | null => {
    const current = readAnswerIdentity(db, project.id)
    if (!current) return null
    if (!visibilityIdentityChanged(scoring, current)) return false
    scoring = answerScoring(db, current)
    return true
  }

  passes: for (;;) {
    counts.examined = 0
    counts.wouldUpdate = 0
    counts.mentioned = 0
    counts.reparsed = 0
    counts.providerErrors = 0
    if (isDryRun) counts.retrievalRelabeled = 0
    let chunks = 0
    for (const chunkIds of snapshotIdChunks(db, runIds)) {
      const first = chunks++ === 0
      for (let tries = 1; ; tries++) {
        // The names may have changed before any chunk after the first, and
        // while the server held the lock a try waited for.
        if (!first || tries > 1) {
          const changed = identityChanged()
          if (changed === null) return counts
          if (changed) {
            if (counts.restarts === VISIBILITY_MAX_RESTARTS) throw projectNamesChanged(project.name, isDryRun)
            counts.restarts++
            continue passes
          }
        }
        const chunk = scoreVisibilityChunk(db, chunkIds, scoring, planVersionByRun, committedCitations)
        if (isDryRun) {
          counts.wouldUpdate += chunk.pending
          counts.mentioned += chunk.mentioned
          counts.retrievalRelabeled += chunk.relabeled
        } else {
          const written = writeVisibilityChunk(db, chunk, project.id, scoring)
          if (!written) {
            if (tries < CHUNK_WRITE_TRIES) continue
            throw new CliError({
              code: 'DATABASE_LOCKED',
              message: `Could not write a chunk of answers for project "${project.name}": another process held the database write lock through ${CHUNK_WRITE_TRIES} tries. Answers written before it stay written. Run the backfill again to finish.`,
              details: { project: project.name, tries: CHUNK_WRITE_TRIES },
              exitCode: EXIT_SYSTEM_ERROR,
            })
          }
          if ('identityChanged' in written) {
            if (!written.identityChanged) return counts
            scoring = answerScoring(db, written.identityChanged)
            if (counts.restarts === VISIBILITY_MAX_RESTARTS) throw projectNamesChanged(project.name, isDryRun)
            counts.restarts++
            continue passes
          }
          for (const { id, patch } of chunk.page) {
            if (patch.rescoredOwnership) committedCitations.add(id)
          }
          counts.updated += written.updated
          counts.mentioned += written.mentioned
          counts.retrievalRelabeled += chunk.relabeled
        }
        counts.examined += chunk.examined
        counts.reparsed += chunk.reparsed
        counts.providerErrors += chunk.providerErrors
        break
      }
    }
    // Writes validated their identity while holding the write lock. A later
    // names change belongs to the server's rescore, not this completed pass.
    if (isDryRun && identityChanged()) {
      if (counts.restarts === VISIBILITY_MAX_RESTARTS) throw projectNamesChanged(project.name, isDryRun)
      counts.restarts++
      continue
    }
    return counts
  }
}

class VisibilityIdentityChanged extends Error {
  constructor(readonly identity: AnswerIdentity | null) { super('Snapshot scoring identity changed') }
}

/** A changed identity rolls back the chunk; null means the write lock stayed busy. */
function writeVisibilityChunk(
  db: DatabaseClient,
  chunk: ScoredVisibilityChunk,
  projectId: string,
  scoring: AnswerScoring,
): ReturnType<typeof writeRescoredSnapshots> | { identityChanged: AnswerIdentity | null } | null {
  try {
    return writeRescoredSnapshots(db, chunk.page, (tx) => {
      const current = readAnswerIdentity(tx, projectId)
      if (!current || visibilityIdentityChanged(scoring, current)) throw new VisibilityIdentityChanged(current)
      // A verdict judged the old text; re-read the rewritten answers'.
      if (chunk.rewrittenIds.length > 0) refreshSnapshotMentionIdentity(tx, chunk.rewrittenIds)
    })
  } catch (error) {
    if (error instanceof VisibilityIdentityChanged) return { identityChanged: error.identity }
    if (isDatabaseLocked(error)) return null
    throw error
  }
}

/**
 * SQLite gave up waiting for another connection's lock: `SQLITE_BUSY`, or an
 * extended code of it, on the `BEGIN IMMEDIATE` that takes the write lock.
 */
function isDatabaseLocked(error: unknown): boolean {
  const code = error instanceof Error ? (error as Error & { code?: unknown }).code : undefined
  return typeof code === 'string' && /^SQLITE_BUSY(?:_|$)/.test(code)
}

/** One chunk of answers, read and scored, with nothing written yet. */
interface ScoredVisibilityChunk {
  page: RescoredSnapshot[]
  /** Answers whose text the chunk rewrites; their verdicts are re-read once it is written. */
  rewrittenIds: string[]
  examined: number
  reparsed: number
  providerErrors: number
  relabeled: number
  /** Answers with something to write. */
  pending: number
  /** Answers scored as mentioned: what a preview reports. */
  mentioned: number
}

function scoreVisibilityChunk(
  db: DatabaseClient,
  chunkIds: string[],
  scoring: AnswerScoring,
  planVersionByRun: ReadonlyMap<string, string | null>,
  committedCitations: ReadonlySet<string>,
): ScoredVisibilityChunk {
  const { projectDomains, ownedUrlPrefixes, projectBrandNames, competitorsForRun } = scoring
  const ownership = { domains: projectDomains, ownedUrlPrefixes }
  const snapshotRows = db.select({
    id: querySnapshots.id,
    runId: querySnapshots.runId,
    executionId: querySnapshots.measurementExecutionId,
    provider: querySnapshots.provider,
    citationState: querySnapshots.citationState,
    rescoredOwnership: querySnapshots.rescoredOwnership,
    answerMentioned: querySnapshots.answerMentioned,
    mentionIdentity: querySnapshots.mentionIdentity,
    answerText: querySnapshots.answerText,
    citedDomains: querySnapshots.citedDomains,
    citedUrls: querySnapshots.citedUrls,
    competitorOverlap: querySnapshots.competitorOverlap,
    recommendedCompetitors: querySnapshots.recommendedCompetitors,
    rawResponse: querySnapshots.rawResponse,
    retrievalStatus: querySnapshots.retrievalStatus,
    retrievalContract: querySnapshots.retrievalContract,
  }).from(querySnapshots)
    .where(inArray(querySnapshots.id, chunkIds))
    .all()
  const chunk: ScoredVisibilityChunk = { page: [], rewrittenIds: [], examined: 0, reparsed: 0, providerErrors: 0, relabeled: 0, pending: 0, mentioned: 0 }

  for (const snapshot of snapshotRows) {
    chunk.examined++
    const reparsedResult = reparseProviderSnapshot(snapshot.provider, snapshot.rawResponse)
    if (reparsedResult) chunk.reparsed++
    if (reparsedResult?.providerError) chunk.providerErrors++

    // Empty prose does not replace stored text. Some providers still return
    // grounding sources for blocked or unfinished answers, which remain
    // evidence for citations even when there is no prose to recover.
    const reparsedText = reparsedResult && reparsedResult.answerText.trim() !== '' ? reparsedResult.answerText : null
    const answerReparse = reparsedText !== null || reparsedResult?.citedDomains.length || reparsedResult?.groundingSources.length ? reparsedResult : null
    const sourceText = reparsedText ?? snapshot.answerText
    const answerText = sourceText ?? ''
    // A name match sentiment judged wrong-subject stays not mentioned,
    // but only while the text it judged stands: a rewritten answer's
    // verdict is re-read from the results for its new text below.
    const textChanged = (snapshot.answerText ?? '') !== answerText
    // No stored text and no text in the payload: nothing to rescore the
    // mention from, so the stored value stands (as in `answer-mentions`).
    const nameMatched = sourceText == null ? undefined : determineAnswerMentioned(answerText, projectBrandNames, projectDomains)
    const nextValue = nameMatched === undefined
      ? snapshot.answerMentioned
      : countsAsMention(nameMatched, textChanged ? null : snapshot.mentionIdentity)
    const mentionChanged = snapshot.answerMentioned !== nextValue
    if (nextValue) chunk.mentioned++

    const nextPatch: Record<string, unknown> = {}

    if (textChanged) {
      nextPatch.answerText = answerText
      // Written as is: a stored verdict judged the old text, and the
      // refresh after the write reads the new text's.
      if (mentionChanged) nextPatch.answerMentioned = nextValue
      chunk.rewrittenIds.push(snapshot.id)
    }

    // An empty payload must not erase stored evidence. Browser answers may
    // have only cached links, including destinations resolved at collection.
    if (isCitationStateMeasured(readCitationState(snapshot))) {
      const evidence = answerReparse ?? {
        citedDomains: snapshot.citedDomains,
        groundingSources: readStoredGroundingSources(snapshot.rawResponse),
      }
      if (answerReparse || snapshot.citedUrls?.length || evidence.groundingSources.length) {
        const state = determineCitationState({ ...evidence, provider: snapshot.provider }, projectDomains, ownedUrlPrefixes, snapshot.citedUrls)
        const changed = snapshot.citationState !== state
        if (changed) nextPatch.citationState = state
        if (changed || (committedCitations.has(snapshot.id) && !isDeepStrictEqual(snapshot.rescoredOwnership, ownership))) {
          nextPatch.rescoredOwnership = ownership
        }
      }
    }

    if (answerReparse) {
      const normalized: NormalizedQueryResult = {
        provider: snapshot.provider,
        answerText,
        citedDomains: answerReparse.citedDomains,
        groundingSources: answerReparse.groundingSources,
        searchQueries: answerReparse.searchQueries,
        // Only feeds the competitor helpers below, which ignore
        // it. Retrieval is written back solely by the narrow OpenAI
        // contract correction after this block.
        retrievalStatus: 'unknown',
      }

      const nextCitedDomains = answerReparse.citedDomains
      const runCompetitors = competitorsForRun(planVersionByRun.get(snapshot.runId), snapshot.executionId)
      const nextCompetitorOverlap = computeCompetitorOverlap(normalized, runCompetitors.domains, runCompetitors.aliases)
      const nextRecommendedCompetitors = extractRecommendedCompetitors(
        normalized.answerText,
        projectDomains,
        normalized.citedDomains,
        runCompetitors.domains,
        projectBrandNames,
        runCompetitors.aliases,
      )
      const nextRawResponse = stringifyStoredSnapshotEnvelope(
        snapshot.rawResponse,
        answerReparse,
      )

      if (JSON.stringify(snapshot.citedDomains) !== JSON.stringify(nextCitedDomains)) {
        nextPatch.citedDomains = nextCitedDomains
      }
      if (JSON.stringify(snapshot.competitorOverlap) !== JSON.stringify(nextCompetitorOverlap)) {
        nextPatch.competitorOverlap = nextCompetitorOverlap
      }
      if (JSON.stringify(snapshot.recommendedCompetitors) !== JSON.stringify(nextRecommendedCompetitors)) {
        nextPatch.recommendedCompetitors = nextRecommendedCompetitors
      }
      if (snapshot.rawResponse !== nextRawResponse) {
        nextPatch.rawResponse = nextRawResponse
      }
    }

    // The request's retrieval, not the answer's: read from any payload.
    const retrievalCorrection = correctStoredOpenAIRetrieval(snapshot, reparsedResult)
    if (retrievalCorrection) {
      chunk.relabeled++
      Object.assign(nextPatch, retrievalCorrection)
    }

    // A changed mention of an answer whose text stands is decided by the
    // write, with the verdict stored then.
    chunk.page.push({ id: snapshot.id, patch: nextPatch, nameMatched: mentionChanged && !textChanged ? nameMatched : undefined })
    if (Object.keys(nextPatch).length > 0 || mentionChanged) chunk.pending++
  }
  return chunk
}

/**
 * The ids of these runs' answers, a page of runs at a time, in chunks of
 * `SNAPSHOT_CHUNK_SIZE`. Each chunk is read and scored with no lock held, then
 * written in its own transaction, before the next chunk is read: no
 * transaction spans a page, and no page of answers is held in memory whole.
 */
function* snapshotIdChunks(db: ReturnType<typeof createClient>, runIds: readonly string[]): Generator<string[]> {
  for (let offset = 0; offset < runIds.length; offset += SNAPSHOT_BATCH_SIZE) {
    const ids = db.select({ id: querySnapshots.id })
      .from(querySnapshots)
      .where(inArray(querySnapshots.runId, runIds.slice(offset, offset + SNAPSHOT_BATCH_SIZE)))
      .orderBy(asc(querySnapshots.id))
      .all()
      .map(row => row.id)
    for (let start = 0; start < ids.length; start += SNAPSHOT_CHUNK_SIZE) {
      yield ids.slice(start, start + SNAPSHOT_CHUNK_SIZE)
    }
  }
}

function reparseProviderSnapshot(
  provider: string,
  rawResponse: string | null,
): ReparsedProviderSnapshot | null {
  const envelope = parseJsonColumn<Record<string, unknown>>(rawResponse, {})
  const apiResponse = resolveStoredApiResponse(envelope)
  if (!apiResponse) return null

  const routedModel = openRouterRouteModel(provider)
  if (routedModel) {
    try { return openrouterAdapter.normalizeResult(openrouterAdapter.parseTrackedQueryResponse!(apiResponse, routedModel)) }
    catch { return null }
  }

  switch (provider) {
    case ProviderNames.openai:
      return reparseOpenAIStoredResult(apiResponse)
    case ProviderNames.claude:
      return reparseClaudeStoredResult(apiResponse)
    case ProviderNames.gemini:
      return reparseGeminiStoredResult(apiResponse)
    case ProviderNames.perplexity:
      return reparsePerplexityStoredResult(apiResponse)
    case ProviderNames.muse:
      return reparseMuseStoredResult(apiResponse)
    default:
      return null
  }
}

function stringifyStoredSnapshotEnvelope(
  rawResponse: string | null,
  reparsed: ReparsedProviderSnapshot,
): string {
  const parsed = parseJsonColumn<Record<string, unknown>>(rawResponse, {})
  const apiResponse = resolveStoredApiResponse(parsed)
  const envelope = apiResponse === parsed ? {} : { ...parsed }

  // Snapshot columns remain the source of truth for these derived values. The stored raw
  // envelope only keeps provider telemetry plus the underlying API payload needed for
  // future reparsing/debugging.
  delete envelope.answerText
  delete envelope.citedDomains
  delete envelope.competitorOverlap
  delete envelope.recommendedCompetitors
  delete envelope.providerError

  return JSON.stringify({
    ...envelope,
    groundingSources: reparsed.groundingSources,
    searchQueries: reparsed.searchQueries,
    ...(reparsed.providerError ? { providerError: reparsed.providerError } : {}),
    ...(apiResponse ? { apiResponse } : {}),
  })
}

// ============================================================================
// Traffic classification backfill
//
// When the classifier's rules learn a new bot, traffic stored before the
// change stays unknown unless it is reclassified. `reclassifyStoredTraffic`
// (traffic-reclassify.ts) does that for unknown raw samples, the hourly rows
// of unrecognized agents, crawler hours whose sampled user agent today's
// rules file elsewhere, AI agent traffic today's trust rules call likely
// fake, and journeys a background call opened; a server also runs it once on
// its own after startup whenever the rules change. This command runs it on
// demand, with an optional project filter and a dry run. Unlike the server's
// pass, it also makes the crawler changes that leave verified hits claimed,
// and its dry run reports them.
// ============================================================================

interface TrafficClassificationBackfillResult extends Omit<StoredTrafficReclassification, 'samples'> {
  project: string | null
  /** Unknown raw samples examined, reclassified, and still unknown. */
  examined: number
  reclassified: number
  unknownBefore: number
  unknownAfter: number
  /** Reclassified samples added to hourly counts. */
  samplesCounted: number
  /** Samples of Canonry's own tools, deleted. */
  samplesRemoved: number
  /** Reclassified samples, and the hits of moved unrecognized and crawler hours, by the bot that received them. */
  byBot: Record<string, number>
}

export async function backfillTrafficClassificationCommand(opts?: {
  project?: string
  dryRun?: boolean
  format?: CliFormat
}): Promise<void> {
  const config = loadConfig()
  const db = createClient(config.database)
  migrate(db)

  const projectFilter = opts?.project?.trim()
  const isDryRun = opts?.dryRun === true
  const isJson = isMachineFormat(opts?.format)

  let projectIds: string[] | undefined
  if (projectFilter) {
    const project = db.select({ id: projects.id }).from(projects).where(eq(projects.name, projectFilter)).get()
    if (!project) {
      throw new CliError({
        code: 'NOT_FOUND',
        message: `Project "${projectFilter}" not found`,
        displayMessage: `Error: no project named "${projectFilter}".`,
        details: { project: projectFilter },
      })
    }
    projectIds = [project.id]
  }

  if (!isJson) {
    const mode = isDryRun ? ' [DRY RUN — no writes]' : ''
    const scope = projectFilter ? `"${projectFilter}"` : 'all projects'
    process.stderr.write(`Re-classifying stored traffic under today's rules for ${scope}${mode}...\n`)
  }

  const countUnknown = () => Number(db
    .select({ n: sql<number>`count(*)` })
    .from(rawEventSamples)
    .where(and(
      eq(rawEventSamples.eventType, RawEventSampleEventTypes.unknown),
      projectIds ? inArray(rawEventSamples.projectId, projectIds) : undefined,
    ))
    .get()?.n ?? 0)
  const unknownBefore = countUnknown()
  // The server's own pass leaves the changes that make verified hits claimed to this command.
  const stored = await reclassifyStoredTraffic(db, { projectIds, dryRun: isDryRun, allowVerificationLoss: true })
  const { samples, dryRun, ...sections } = stored
  const byBot = { ...samples.byBot }
  for (const moved of [sections.unrecognized.byBot, sections.crawlers.byBot]) {
    for (const [bot, hits] of Object.entries(moved)) byBot[bot] = (byBot[bot] ?? 0) + hits
  }

  emitTrafficClassificationReport({
    project: projectFilter ?? null,
    examined: samples.examined,
    reclassified: samples.reclassified,
    unknownBefore,
    // A dry run writes nothing, so its count after is what the pass found.
    unknownAfter: dryRun
      ? unknownBefore - samples.reclassified - samples.removed + sections.crawlers.samplesNowUnknown
      : countUnknown(),
    samplesCounted: samples.counted,
    samplesRemoved: samples.removed,
    dryRun,
    byBot,
    ...sections,
  }, isJson)
}

/** "claude-searchbot 4, amzn-searchbot 6", busiest first. */
function formatHitsByBot(byBot: Record<string, number>): string {
  return Object.entries(byBot).sort(([, a], [, b]) => b - a).map(([bot, hits]) => `${bot} ${hits}`).join(', ')
}

function emitTrafficClassificationReport(
  result: TrafficClassificationBackfillResult,
  isJson: boolean,
): void {
  if (isJson) {
    printJson(result)
    return
  }
  const verb = result.dryRun ? 'Would re-classify' : 'Re-classified'
  const indent = '                       '
  console.log(`\nTraffic classification ${result.dryRun ? 'preview' : 'recovery'} complete.`)
  console.log(`  Examined unknowns:   ${result.examined}`)
  console.log(`  ${verb}:        ${result.reclassified}`)
  console.log(`  Unknown before:      ${result.unknownBefore}`)
  console.log(`  Unknown after:       ${result.unknownAfter}`)
  console.log(`  Unrecognized rows:   ${result.unrecognized.examined} examined, ${result.unrecognized.moved} moved to a bot (${result.unrecognized.movedHits} hits), ${result.unrecognized.renamed} renamed, ${result.unrecognized.removed} removed`)
  const { crawlers } = result
  console.log(`  Crawler rows:        ${crawlers.examined} examined; ${crawlers.moved} moved to the crawler their user agent names today (${crawlers.movedHits} hits), ${crawlers.toUserFetch} to AI user fetch (${crawlers.toUserFetchHits} hits), ${crawlers.toUnrecognized} back to unrecognized agents (${crawlers.toUnrecognizedHits} hits), ${crawlers.removed} of Canonry's own tools removed (${crawlers.removedHits} hits)`)
  if (Object.keys(crawlers.byBot).length > 0) console.log(`${indent}Hits moved to: ${formatHitsByBot(crawlers.byBot)}`)
  console.log(`${indent}${crawlers.unverifiedHits} verified hits no longer verified; ${crawlers.samplesRelabeled} samples relabeled (${crawlers.samplesNowUnknown} now unknown), ${crawlers.samplesRemoved} removed`)
  if (crawlers.unknownBot > 0) console.log(`${indent}${crawlers.unknownBot} rows under a bot this version has no rule for (a newer release wrote them) left as they are`)
  console.log(`  Fake agent hits:     ${result.agentHits.moved} hourly rows moved to likely fake (${result.agentHits.movedHits} hits)`)
  console.log(`  Agent requests:      ${result.agentRequests.removed} removed (${result.agentRequests.probes} asked for a scanner path)`)
  console.log(`  Browser agent files: ${result.agentRequests.pageResources} stored requests its pages made by themselves removed`)
  console.log(`  Journeys:            ${result.journeys.visitorsRemoved} visitors and ${result.journeys.visitsRemoved} visits removed, ${result.journeys.visitsRelanded} visits now start at a different page`)
  console.log(`  Split visitors:      ${result.journeyMerges.visitorsMerged} joined to the same person's first visitor, seen from another IP (${result.journeyMerges.visitsJoined} visits merged)`)
  if (result.orphans > 0) console.log(`  Orphaned rows:       ${result.orphans} left as they are: their project or traffic source no longer exists`)
  if (Object.keys(result.byBot).length > 0) {
    console.log(`  By bot:`)
    const sorted = Object.entries(result.byBot).sort(([, a], [, b]) => b - a)
    for (const [bot, count] of sorted) {
      console.log(`    ${count.toString().padStart(5)}  ${bot}`)
    }
  }
  if (result.dryRun) {
    console.log(`\nNo DB writes performed. Re-run without --dry-run to apply.`)
  }
}
