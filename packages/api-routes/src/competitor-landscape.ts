import { and, desc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { ZodError } from 'zod'
import {
  auditLog,
  competitors,
  domainClassifications,
  groupRunsByCreatedAt,
  measurementPlanVersions,
  querySnapshots,
  queries,
  runs,
  type DatabaseClient,
} from '@canonry/canonry-db'
import {
  brandKeyFromText,
  canonicalSimpleMeasurementDefinitionJson,
  CitedUrlCaptureStatuses,
  compareText as compareStoredIds,
  competitorIdentityAliases,
  competitorLandscapeQuerySchema,
  COMPETITOR_LANDSCAPE_COUNT_UNITS,
  COMPETITOR_LANDSCAPE_MODEL_GROUP_LIMIT,
  COMPETITOR_LANDSCAPE_OBSERVED_NAME_LIMIT,
  COMPETITOR_LANDSCAPE_RANKED_ROW_LIMIT,
  hostOf,
  isCitationStateMeasured,
  LATEST_RUN_ID,
  notFound,
  parseRunIdFilter,
  parseInclusiveEndMs,
  parseStoredMeasurementPlanAnyVersion,
  parseWindow,
  percentOf,
  POOLED_RUN_ID_LIMIT,
  readCitationState,
  registrableDomain,
  RunKinds,
  RunStatuses,
  RunTriggers,
  measurementDraftEtag,
  normalizeCompetitorDomain,
  surfaceClassFromCompetitorType,
  validationError,
  windowCutoff,
  type CompetitorLandscapeQueryClass,
  type CompetitorLandscapeQuery,
  type CompetitorIdentityInput,
  type CompetitorLandscapeModelComparison,
  type CompetitorLandscapeResponse,
  type StoredCitationObservation,
} from '@canonry/canonry-contracts'
import {
  buildCompetitorLandscapeHistory,
  storedDirectCompetitorDomains,
  type CompetitorLandscapeIdentity,
  type CompetitorLandscapeSurfaceClass,
  type ObservedShareFrame,
} from '@canonry/canonry-intelligence'
import { isScopedRun, notProbeRun, notScopedRun, resolveProject } from './helpers.js'
import { buildMentionShareInputs, observedCompetitorNames, projectQueryClassifier } from './mention-share-inputs.js'
import { activeMeasurementPlan } from './measurement-overview.js'
import { draftRow, parseStoredAuthoring } from './measurement-draft-repo.js'
import { latestMeasurementRun, measurementPlanV2ReportTargets, measurementSnapshotSources } from './measurement-report-adapter.js'
import { measurementRunCompleteness } from './measurement-run-completeness.js'
import { classifyModelEvidence } from './model-evidence.js'
import { createTargetMentionReader } from './measurement-report.js'
import { competitorIdentityColumns } from './competitor-writes.js'
import { readCompetitorNames } from './competitor-names.js'
import { readMarketCompetitorNames } from './market-competitor-names.js'
import { marketPinsFromGroups, storedPlanPinGroups } from './plan-competitors.js'
import { readStoredGroundingSources } from './snapshot-competitor-refresh.js'
import { frozenSimpleDefinitions } from './simple-measurement-definitions.js'
import { simpleSweeps } from './visibility-report.js'
import { locationMatches } from './visibility-report-reader.js'

type RawQuery = {
  window?: string
  from?: string
  to?: string
  groupKey?: string
  scope?: string
  provider?: string
  model?: string
  groupBy?: string
  queryClass?: string
  location?: string
  runId?: string
  answers?: string
  namedInstead?: string
}

export interface LandscapePin extends CompetitorLandscapeIdentity {
  aliases: string[]
}

export interface FrozenPlanScope {
  executionNodeKeys: Set<string>
  queryClassesByExecution: Map<string, Set<'branded' | 'non-brand'>>
  competitors: LandscapePin[]
  /** `wrongSubjectTargetKeys` is the answer's stored sentiment verdicts (Properties judged wrong-subject). */
  mentioned: (answerText: string | null, executionId: string | null, citedUrls: readonly string[], wrongSubjectTargetKeys: readonly string[] | null) => boolean | null
}

export interface AdvancedScope {
  kind: 'group' | 'all-markets'
  groupKey?: string
  activePinned: LandscapePin[]
  pendingPins: LandscapePin[]
  activeRevision: number
  draft: { etag: string; pendingCompetitorDomains: string[] } | null
  runScopes: Map<string, FrozenPlanScope>
}

export interface LandscapePopulationSelection {
  runIds?: readonly string[]
  snapshotIds?: readonly string[]
  answerTextCap?: number
}

export const COMPETITOR_SUGGESTION_MAX_ANSWER_ROWS = 10_000

/** The pooled pin identity used by the landscape and suggestion readers. */
export function selectLandscapePinnedIdentities(
  advanced: AdvancedScope | null,
  projectPins: readonly LandscapePin[],
  marketNames: ReadonlyMap<string, readonly string[]>,
): LandscapePin[] {
  const marketPinned = mergePins(advanced?.pendingPins ?? [], advanced?.activePinned ?? [], projectPins)
  return marketNames.size === 0 ? marketPinned : mergePins(marketPinned, marketPinned.flatMap((pin) => {
    const learned = marketNames.get(normalizeCompetitorDomain(pin.domain))
    return learned ? [{ domain: pin.domain, label: pin.label, labelSource: 'domain' as const, aliases: [...learned] }] : []
  }))
}

/** Shared stored run and snapshot population used by landscape and suggestions. */
export function selectLandscapePopulation(
  app: Pick<FastifyInstance, 'db'>,
  projectName: string,
  filters: CompetitorLandscapeQuery,
  selection?: LandscapePopulationSelection,
) {
  const project = resolveProject(app.db, projectName)
  const lowerBound = filters.from !== undefined
    ? `${filters.from}T00:00:00.000Z`
    : windowCutoff(parseWindow(filters.window))
  const upperBoundMs = filters.to !== undefined ? parseInclusiveEndMs(filters.to) : null
  if (filters.to !== undefined && upperBoundMs === null) {
    throw validationError('Invalid "to" date. Expected a calendar date as YYYY-MM-DD.')
  }
  const upperBound = upperBoundMs !== null ? new Date(upperBoundMs).toISOString() : null
  const latestRunIds = filters.runId === LATEST_RUN_ID
    ? latestSweepRuns(app.db, project.id).map(run => run.id)
    : null
  const namedRunIds = filters.runId === undefined || latestRunIds ? [] : parseRunIdFilter(filters.runId)
  if (namedRunIds.length) {
    // A check with one of its runs missing would read as a smaller check. Name the run instead, as the source list does.
    const stored = new Set(app.db.select({ id: runs.id }).from(runs).where(and(
      eq(runs.projectId, project.id), eq(runs.kind, RunKinds['answer-visibility']), inArray(runs.id, namedRunIds),
    )).all().map(run => run.id))
    const missing = namedRunIds.find(id => !stored.has(id))
    if (missing !== undefined) throw notFound('Answer-visibility run', missing)
  }
  const candidateRuns = app.db.select().from(runs).where(and(
    eq(runs.projectId, project.id),
    eq(runs.kind, RunKinds['answer-visibility']),
    selection?.runIds ? inArray(runs.id, [...selection.runIds]) : undefined,
    latestRunIds ? inArray(runs.id, latestRunIds) : namedRunIds.length ? inArray(runs.id, namedRunIds) : undefined,
    lowerBound ? gte(runs.createdAt, lowerBound) : undefined,
    upperBound ? lte(runs.createdAt, upperBound) : undefined,
  )).all()
  const advanced = filters.groupKey || filters.scope === 'all-markets'
    ? resolveAdvancedScope(app, project.id, filters.groupKey ? 'group' : 'all-markets', filters.groupKey, candidateRuns)
    : null
  const queryTextById = new Map(app.db.select({ id: queries.id, query: queries.query })
    .from(queries).where(eq(queries.projectId, project.id)).all().map(row => [row.id, row.query]))
  const queryClassifier = projectQueryClassifier(project)
  if (!advanced && filters.queryClass && filters.queryClass !== 'all' && !queryClassifier) {
    throw validationError(
      `Query class "${filters.queryClass}" needs a brand name or alias on this project. Add one, or omit queryClass for a pooled landscape.`,
    )
  }
  const allSnapshots = candidateRuns.length === 0
    ? []
    : app.db.select({
      id: querySnapshots.id,
      runId: querySnapshots.runId,
      queryId: querySnapshots.queryId,
      queryText: querySnapshots.queryText,
      provider: querySnapshots.provider,
      model: querySnapshots.model,
      servedModel: querySnapshots.servedModel,
      answerMentioned: querySnapshots.answerMentioned,
      mentionIdentity: querySnapshots.mentionIdentity,
      wrongSubjectTargetKeys: querySnapshots.wrongSubjectTargetKeys,
      answerText: selection?.answerTextCap === undefined
        ? querySnapshots.answerText
        : sql<string | null>`null`,
      recommendedCompetitors: querySnapshots.recommendedCompetitors,
      citationState: querySnapshots.citationState,
      retrievalStatus: querySnapshots.retrievalStatus,
      citedDomains: querySnapshots.citedDomains,
      citedUrls: querySnapshots.citedUrls,
      captureStatus: querySnapshots.captureStatus,
      rawResponse: selection?.answerTextCap === undefined && advanced && filters.answers === 'not-mentioned'
        ? sql<string | null>`case when ${querySnapshots.citedUrls} is null then ${querySnapshots.rawResponse} else null end`
        : sql<string | null>`null`,
      location: querySnapshots.location,
      requestedContext: querySnapshots.requestedContext,
      measurementExecutionId: querySnapshots.measurementExecutionId,
      createdAt: querySnapshots.createdAt,
    }).from(querySnapshots).where(inArray(querySnapshots.runId, candidateRuns.map(run => run.id))).all()
  const runById = new Map(candidateRuns.map(run => [run.id, run]))
  const selectedIds = selection?.snapshotIds ? new Set(selection.snapshotIds) : null
  const inScope = allSnapshots.filter(snapshot => (!selectedIds || selectedIds.has(snapshot.id)) && snapshotMatchesFilters({
    snapshot,
    filters,
    advanced,
    queryTextById,
    queryClassifier,
  }))
  const eligibleRuns = new Set(candidateRuns
    .filter(run => run.trigger !== RunTriggers.probe && (run.status === RunStatuses.completed || run.status === RunStatuses.partial))
    .map(run => run.id))
  const eligibleSnapshots = inScope.filter(snapshot => eligibleRuns.has(snapshot.runId))
  if (selection?.answerTextCap !== undefined && eligibleSnapshots.length > selection.answerTextCap) {
    throw validationError(
      `Competitor suggestions cover ${eligibleSnapshots.length} eligible answer rows, exceeding the ${selection.answerTextCap}-row exact-read limit. Narrow the window or select one Advanced market with groupKey and try again.`,
      {
        reason: 'competitor-suggestions-answer-cap',
        eligibleAnswers: eligibleSnapshots.length,
        maxAnswers: selection.answerTextCap,
        window: filters.window ?? 'all',
        queryClass: filters.queryClass ?? 'all',
        groupKey: filters.groupKey ?? null,
        guidance: ['narrow the window', 'use groupKey for one Advanced market'],
      },
    )
  }
  const hydratedInScope = selection?.answerTextCap === undefined || eligibleSnapshots.length === 0
    ? inScope
    : (() => {
      const answerTextById = new Map(app.db.select({ id: querySnapshots.id, answerText: querySnapshots.answerText })
        .from(querySnapshots)
        .where(inArray(querySnapshots.id, eligibleSnapshots.map(snapshot => snapshot.id)))
        .all()
        .map(row => [row.id, row.answerText]))
      return inScope.map(snapshot => eligibleRuns.has(snapshot.runId)
        ? { ...snapshot, answerText: answerTextById.get(snapshot.id) ?? null }
        : snapshot)
    })()
  // Recover direct pages only after scope and row admission. Keep siblings on
  // the same shared host, and leave Advanced mention evidence untouched.
  const sharedHosts = new Set(project.ownedUrlPrefixes.map(prefix => hostOf(prefix)))
  const directPages = new Map<string, string[]>()
  if (sharedHosts.size) {
    const incomplete = eligibleSnapshots
      .filter(snapshot => snapshot.captureStatus !== CitedUrlCaptureStatuses.complete)
      .map(snapshot => snapshot.id)
    for (let offset = 0; offset < incomplete.length; offset += 100) {
      const rows = app.db.select({ id: querySnapshots.id, raw: querySnapshots.rawResponse })
        .from(querySnapshots).where(inArray(querySnapshots.id, incomplete.slice(offset, offset + 100))).all()
      for (const row of rows) {
        const pages = readStoredGroundingSources(row.raw).map(source => source.uri)
          .filter(uri => sharedHosts.has(hostOf(uri)))
        if (pages.length) directPages.set(row.id, pages)
      }
    }
  }
  return {
    project,
    filters,
    candidateRuns,
    advanced,
    queryTextById,
    queryClassifier,
    allSnapshots,
    runById,
    inScope: hydratedInScope,
    eligibleRuns,
    excludedProbeResults: inScope.filter(snapshot => runById.get(snapshot.runId)?.trigger === RunTriggers.probe).length,
    excludedNonCompletedResults: inScope.filter(snapshot => {
      const run = runById.get(snapshot.runId)
      return run !== undefined && run.trigger !== RunTriggers.probe
        && run.status !== RunStatuses.completed && run.status !== RunStatuses.partial
    }).length,
    eligibleSnapshots: hydratedInScope.filter(snapshot => eligibleRuns.has(snapshot.runId)).map(snapshot => {
      const pages = directPages.get(snapshot.id)
      const sourceUrls = pages ? [...new Set([...(snapshot.citedUrls ?? []), ...pages])] : snapshot.citedUrls
      return { ...snapshot, sourceUrls }
    }),
  }
}

export { COMPETITOR_LANDSCAPE_RANKED_ROW_LIMIT }

/**
 * Whether an answer belongs in a cited rate: its engine returns sources, even
 * if this answer listed none. The visibility report divides by the same answers,
 * except that on an Advanced plan it leaves out one whose sources were only
 * partly saved. Here that answer stays, with the links it did save, and
 * `incompleteSourceResults` counts it.
 */
function citationMeasured(snapshot: StoredCitationObservation): boolean {
  return isCitationStateMeasured(readCitationState(snapshot))
}

/**
 * Read-time competitor landscape over persisted snapshots only. This route does
 * no discovery, classification, provider request, or write — pinning changes
 * which stored evidence is presented, not what was measured.
 */
export async function competitorLandscapeRoutes(app: FastifyInstance) {
  app.get<{
    Params: { name: string }
    Querystring: RawQuery
  }>('/projects/:name/analytics/competitors', async (request) => {
    return readCompetitorLandscape(app, request.params.name, request.query)
  })
}

/**
 * The runs of the project's latest sweep: what `runId=latest` reads. With an
 * active measurement plan it is the run the measurement reads display, the
 * newest completed whole-project run of the active revision (or a comparable
 * one). Without a plan it is the newest completed or partial sweep that filled
 * every slot it promised, with one run per location when the sweep fanned out
 * across locations. Empty when no sweep qualifies.
 */
export function latestSweepRuns(db: DatabaseClient, projectId: string): Array<typeof runs.$inferSelect> {
  const active = activeMeasurementPlan(db, projectId)
  if (active) {
    const run = latestMeasurementRun(db, projectId, active.version.id, [RunStatuses.completed])
    return run ? [run] : []
  }
  const candidates = db.select().from(runs).where(and(
    eq(runs.projectId, projectId),
    eq(runs.kind, RunKinds['answer-visibility']),
    inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]),
    notProbeRun(),
    // A spot check (a list of queries, or a slice of a plan) is never the
    // latest sweep.
    notScopedRun(),
  )).orderBy(desc(runs.createdAt), desc(runs.id)).all()
  for (const group of groupRunsByCreatedAt(candidates)) {
    const whole = group.filter(run => measurementRunCompleteness(db, run.id).complete)
    if (whole.length > 0) return whole
  }
  return []
}

/**
 * Audit actions written only when they change the names a competitor matcher
 * reads: a curated alias set (`competitors.aliases-updated`) and an
 * answer-derived names change (`competitors.auto-aliases-updated`, project
 * competitors and market-only pins alike).
 */
const COMPETITOR_NAME_CHANGE_ACTIONS = ['competitors.aliases-updated', 'competitors.auto-aliases-updated']

/**
 * Each published revision's market pin names, by database and version id:
 * for every market (group key) and pinned registrable domain, the sorted
 * brand keys of the pin's label and aliases. A published revision never
 * changes, so one parse serves every later read; bounded so a long-lived
 * server holds only the revisions it reads.
 */
const revisionPinNameCaches = new WeakMap<Pick<DatabaseClient, 'select'>, Map<string, Map<string, string>>>()
const REVISION_PIN_NAME_CACHE_LIMIT = 256

function revisionPinNames(db: Pick<DatabaseClient, 'select'>, versionId: string): Map<string, string> {
  let cache = revisionPinNameCaches.get(db)
  if (!cache) revisionPinNameCaches.set(db, cache = new Map<string, Map<string, string>>())
  const cached = cache.get(versionId)
  if (cached) return cached
  const row = db.select({ canonicalJson: measurementPlanVersions.canonicalJson })
    .from(measurementPlanVersions)
    .where(eq(measurementPlanVersions.id, versionId))
    .get()
  const names = new Map<string, string>()
  for (const group of row ? storedPlanPinGroups(row.canonicalJson) : []) {
    for (const pin of marketPinsFromGroups([group])) {
      names.set(JSON.stringify([group.stableKey, pin.domain]), JSON.stringify([...new Set(pin.names.map(brandKeyFromText))].sort()))
    }
  }
  if (row) cache.set(versionId, names)
  while (cache.size > REVISION_PIN_NAME_CACHE_LIMIT) cache.delete(cache.keys().next().value!)
  return names
}

/**
 * When a published revision last renamed a market pin, or null: the publish
 * time of the newest v2 revision that pins a domain in a market the v2
 * revision before it pinned the same domain in, under a label or aliases with
 * other brand keys. The active revision's pins reinterpret every stored
 * answer of their market (the Advanced landscape), so that publish restated
 * the market's history. A pin new to a market, or dropped from one, is a
 * competitor added or removed, not renamed; a pending draft's pins are not
 * read here. Read from the immutable revisions themselves, so every
 * publisher (draft publish, the legacy v1 PUT, a query-tracking publish) is
 * covered. Revisions with one compiled checksum pin the same names and are
 * not parsed.
 */
function readMarketPinRenamedAt(db: Pick<DatabaseClient, 'select'>, projectId: string): string | null {
  const versions = db.select({
    id: measurementPlanVersions.id,
    createdAt: measurementPlanVersions.createdAt,
    compiledChecksum: measurementPlanVersions.compiledChecksum,
  })
    .from(measurementPlanVersions)
    .where(and(eq(measurementPlanVersions.projectId, projectId), eq(measurementPlanVersions.schemaVersion, 2)))
    .orderBy(desc(measurementPlanVersions.revision))
    .all()
  for (let index = 0; index + 1 < versions.length; index++) {
    const next = versions[index]!
    const previous = versions[index + 1]!
    if (next.compiledChecksum !== null && next.compiledChecksum === previous.compiledChecksum) continue
    const before = revisionPinNames(db, previous.id)
    for (const [key, names] of revisionPinNames(db, next.id)) {
      const was = before.get(key)
      if (was !== undefined && was !== names) return next.createdAt
    }
  }
  return null
}

/**
 * WHEN THE PROJECT'S COMPETITOR NAMES LAST CHANGED, or null when they never did.
 *
 * The read-time competitor readers score stored answers with the names the
 * project has NOW, so a change to them restates every period read before it,
 * months already reported included. The landscape reads every kind of name
 * below; project-frame share of voice in `visibility-compare` and the
 * analytics mention share read tracked competitors only (curated plus
 * auto-detected, minus blocked), so a market pin or learned-name change moves
 * this time without changing those figures. Frozen readers (a Simple
 * definition's names, each Advanced revision's own names) are not restated.
 * This is the newest of:
 * - an audit row that changed a competitor's curated, auto-detected or
 *   blocked names: the two actions above, any write whose diff carries the
 *   shared alias-change fields (`aliasChanges` / `autoAliasChanges` from
 *   `competitorAliasAuditFields` and `marketPinWriteAuditFields`: a
 *   competitor set write, an apply, a discovery promote, a market pin
 *   write), a block that removed an auto name (`removedAutoAliases`), and a
 *   project update whose new identity dropped a competitor name;
 * - an audit row whose write claimed, released or dropped a name learned for
 *   a competitor only an Advanced market pins (`marketNameChanges`, from
 *   `marketNameChanges` in `src/market-competitor-names.ts`): a project
 *   update, an apply, every competitor route that writes (set, add, alias
 *   set, block, unblock, both deletes), a discovery promote and every market
 *   pin write;
 * - a published revision that renamed an Advanced market pin
 *   (`readMarketPinRenamedAt`).
 * Both are written in the transaction that commits the change, so this is
 * never later than the first read that used the new names. Adding or
 * removing a competitor or a pin that moves no stored or learned name, and a block or
 * unblock that changed no stored or learned name, are not names changes.
 */
export function readCompetitorIdentityChangedAt(db: Pick<DatabaseClient, 'select'>, projectId: string): string | null {
  const diff = auditLog.diff
  const row = db.select({ at: sql<string | null>`max(${auditLog.createdAt})` })
    .from(auditLog)
    .where(and(
      eq(auditLog.projectId, projectId),
      or(
        inArray(auditLog.action, COMPETITOR_NAME_CHANGE_ACTIONS),
        sql`(json_valid(${diff}) AND (
          json_type(${diff}, '$.aliasChanges') = 'array'
          OR json_type(${diff}, '$.autoAliasChanges') = 'array'
          OR json_type(${diff}, '$.removedAutoAliases') = 'array'
          OR json_type(${diff}, '$.marketNameChanges') = 'array'
          OR (${auditLog.action} = 'project.updated' AND (
            json_type(${diff}, '$.droppedCompetitorAliases') = 'array'
            OR json_type(${diff}, '$.droppedAutoAliases') = 'array'
          ))
        ))`,
      ),
    ))
    .get()
  const audited = row?.at ?? null
  const renamed = readMarketPinRenamedAt(db, projectId)
  if (audited === null) return renamed
  return renamed !== null && renamed > audited ? renamed : audited
}

/**
 * When the tracked competitor set last changed, or null when it never did.
 * Replacements written by older servers had no added/removed arrays, so those
 * rows are changes conservatively. A current no-op replacement carries both
 * arrays as empty lists and is deliberately ignored.
 */
export function readCompetitorSetChangedAt(db: Pick<DatabaseClient, 'select'>, projectId: string): string | null {
  const diff = auditLog.diff
  const row = db.select({ at: sql<string | null>`max(${auditLog.createdAt})` })
    .from(auditLog)
    .where(and(
      eq(auditLog.projectId, projectId),
      or(
        sql`(${auditLog.action} = 'competitors.appended' AND json_type(CASE WHEN json_valid(${diff}) THEN ${diff} ELSE '{}' END, '$.added') = 'array' AND json_array_length(CASE WHEN json_valid(${diff}) THEN ${diff} ELSE '{}' END, '$.added') > 0)`,
        sql`(${auditLog.action} = 'competitors.deleted' AND json_type(CASE WHEN json_valid(${diff}) THEN ${diff} ELSE '{}' END, '$.deleted') = 'array' AND json_array_length(CASE WHEN json_valid(${diff}) THEN ${diff} ELSE '{}' END, '$.deleted') > 0)`,
        sql`(${auditLog.action} = 'discovery.promoted' AND json_type(CASE WHEN json_valid(${diff}) THEN ${diff} ELSE '{}' END, '$.competitors') = 'array' AND json_array_length(CASE WHEN json_valid(${diff}) THEN ${diff} ELSE '{}' END, '$.competitors') > 0)`,
        sql`(${auditLog.action} = 'competitors.replaced' AND (
          json_type(CASE WHEN json_valid(${diff}) THEN ${diff} ELSE '{}' END, '$.added') IS NULL
          OR json_type(CASE WHEN json_valid(${diff}) THEN ${diff} ELSE '{}' END, '$.removed') IS NULL
          OR json_type(CASE WHEN json_valid(${diff}) THEN ${diff} ELSE '{}' END, '$.added') <> 'array'
          OR json_type(CASE WHEN json_valid(${diff}) THEN ${diff} ELSE '{}' END, '$.removed') <> 'array'
          OR json_array_length(CASE WHEN json_valid(${diff}) THEN ${diff} ELSE '{}' END, '$.added') > 0
          OR json_array_length(CASE WHEN json_valid(${diff}) THEN ${diff} ELSE '{}' END, '$.removed') > 0
        ))`,
      ),
    ))
    .get()
  return row?.at ?? null
}

type DatedRun = Pick<typeof runs.$inferSelect, 'id' | 'createdAt'>

function newestFirst(left: DatedRun, right: DatedRun): number {
  return left.createdAt === right.createdAt ? compareStoredIds(right.id, left.id) : compareStoredIds(right.createdAt, left.createdAt)
}

/** Run ids newest first (id DESC within one timestamp), capped for the response. */
export function pooledRunIds(pooled: readonly DatedRun[]): string[] {
  return [...pooled].sort(newestFirst).slice(0, POOLED_RUN_ID_LIMIT).map(run => run.id)
}

function trendSweeps(counted: readonly (typeof runs.$inferSelect)[], advanced: AdvancedScope | null) {
  const whole = counted.filter(run => !isScopedRun(run)).sort(newestFirst)
  // A project-scope override can classify plan assignments by text. Preserve
  // its summary but never chart it as a frozen assignment.
  if (!whole.length || (!advanced && whole.some(run => run.measurementPlanVersionId))) return
  const sweeps = advanced ? whole.map(run => [run]) : simpleSweeps(whole)
  const checks = sweeps.slice(0, POOLED_RUN_ID_LIMIT).reverse()
  return {
    checks,
    runIds: new Set(checks.flatMap(check => check.map(run => run.id))),
    truncated: checks.length < sweeps.length || checks.some(check => check.length > POOLED_RUN_ID_LIMIT),
  }
}

/** The newest check among the counted runs, as all the runs it is made of. */
function latestCheck(counted: readonly (typeof runs.$inferSelect)[], advanced: AdvancedScope | null): CompetitorLandscapeResponse['latestCheck'] {
  const whole = counted.filter(run => !isScopedRun(run))
  const ordered = [...(whole.length ? whole : counted)].sort(newestFirst)
  const check = advanced ? ordered.slice(0, 1) : simpleSweeps(ordered)[0] ?? []
  return check.length ? { createdAt: check[0]!.createdAt, runIds: check.map(run => run.id) } : undefined
}

/** Internal readers may pin a run/answer population without changing scope rules. */
/**
 * Everything a landscape read does before it counts: the filters, the stored
 * population, the answers in scope, and the counting step itself. One read
 * builds it once and may count several slices of its answers with it.
 */
function landscapeContext(
  app: Pick<FastifyInstance, 'db'>,
  projectName: string,
  query: RawQuery,
  selection?: { runIds: readonly string[]; snapshotIds?: readonly string[]; autoAdvanced?: boolean },
  identity?: { projectCompetitors?: readonly CompetitorIdentityInput[]; marketNames?: ReadonlyMap<string, string[]> },
) {
    const project = resolveProject(app.db, projectName)
    const parsed = competitorLandscapeQuerySchema.safeParse({ ...query, ...(query.window !== undefined ? { window: parseWindow(query.window) } : {}) })
    if (!parsed.success) {
      throw validationError('Invalid competitor landscape query', { issues: parsed.error.issues })
    }
    const filters = parsed.data
    // A class split on a v2 project must use the plan's frozen assignment
    // classes. The text classifier disagrees with them (a plan can mark a query
    // branded that names no brand alias, and the reverse), so a project-scope
    // read would report a different non-brand base than every plan surface.
    // An explicit `scope` or `groupKey` still wins.
    const classSplitByDefault = filters.scope === undefined && filters.groupKey === undefined
      && ((filters.queryClass !== undefined && filters.queryClass !== 'all') || filters.answers === 'not-mentioned')
    if ((selection?.autoAdvanced || classSplitByDefault)
      && activeMeasurementPlan(app.db, project.id)?.plan.schemaVersion === 2) filters.scope = 'all-markets'
    const window = parseWindow(filters.window)
    const population = selectLandscapePopulation(app, projectName, filters, selection)
    const { advanced, queryTextById, eligibleSnapshots } = population
    let unknownMentionAnswers = 0
    const simpleMentionInputs = !advanced && filters.answers === 'not-mentioned'
      ? buildMentionShareInputs({ project, competitors: [], snapshots: eligibleSnapshots, queryTextById })
      : undefined
    const snapshots = filters.answers !== 'not-mentioned' ? eligibleSnapshots : eligibleSnapshots.filter((snapshot, index) => {
      const mentioned = advanced
        ? advanced.runScopes.get(snapshot.runId)?.mentioned(snapshot.answerText, snapshot.measurementExecutionId, measurementSnapshotSources(snapshot).urls, snapshot.wrongSubjectTargetKeys) ?? null
        : snapshot.answerText === null || !simpleMentionInputs!.classified ? null : simpleMentionInputs!.snapshots[index]!.projectMentioned
      if (mentioned === null) unknownMentionAnswers++
      return mentioned === false
    })
    const classificationRows = app.db.select({
      domain: domainClassifications.domain,
      competitorType: domainClassifications.competitorType,
    }).from(domainClassifications).where(eq(domainClassifications.projectId, project.id)).all()
    const classifications = new Map<string, CompetitorLandscapeSurfaceClass>()
    for (const row of classificationRows) {
      // Classifications are persisted per exact cited host. Keep that identity
      // here; the history engine resolves deterministic eTLD+1 conflicts.
      const domain = hostOf(row.domain)
      if (!domain) continue
      const storedClass = surfaceClassFromCompetitorType(row.competitorType)
      const surfaceClass: CompetitorLandscapeSurfaceClass = storedClass === 'direct-competitor'
        || storedClass === 'ota-aggregator'
        || storedClass === 'editorial-media'
        || storedClass === 'other'
        ? storedClass
        : 'unknown'
      classifications.set(domain, surfaceClass)
    }

    // Curated and auto-detected aliases reinterpret stored history at read
    // time, like the pin itself. The names a page shows (`competitorNames`) are never matched.
    // An Advanced read lists the draft's competitors too, so it takes their names from there.
    const competitorNames = readCompetitorNames(app.db, project.id, advanced?.pendingPins)
    const projectPinInputs = identity?.projectCompetitors ?? app.db.select(competitorIdentityColumns)
      .from(competitors)
      .where(eq(competitors.projectId, project.id))
      .orderBy(competitors.domain)
      .all()
    const projectPins = projectPinInputs.map(row => ({
        domain: row.domain,
        label: row.domain,
        labelSource: 'domain' as const,
        aliases: competitorIdentityAliases(row),
      }))
    // Names learned for a competitor only a market pins reinterpret history
    // like a project pin's auto names do, and only on that pin: never a new
    // pin, never a project competitor's.
    const marketNames = advanced
      ? identity?.marketNames ?? readMarketCompetitorNames(app.db, project.id)
      : new Map<string, string[]>()
    const pinned = selectLandscapePinnedIdentities(advanced, projectPins, marketNames)
    const projectIdentity = {
      domain: project.canonicalDomain,
      label: project.displayName,
      domains: [project.canonicalDomain, ...(project.ownedDomains ?? [])],
      ownedUrlPrefixes: project.ownedUrlPrefixes,
    }
    const mapHistorySnapshots = (
      selectedSnapshots: typeof snapshots,
      projectMentionedAt: (index: number) => boolean,
      trendRunIds?: ReadonlySet<string>,
    ) => selectedSnapshots.map((snapshot, i) => ({
      id: snapshot.id,
      ...(trendRunIds?.has(snapshot.runId) ? { trendRunId: snapshot.runId } : {}),
      createdAt: snapshot.createdAt,
      answerText: snapshot.answerText,
      projectMentioned: projectMentionedAt(i),
      // An engine that returns no sources cites nobody, whatever its row stored.
      citedDomains: citationMeasured(snapshot) ? snapshot.citedDomains : [],
      citedUrls: citationMeasured(snapshot) ? snapshot.sourceUrls : null,
      ...(advanced ? { frozenCompetitors: advanced.runScopes.get(snapshot.runId)?.competitors ?? [] } : {}),
    }))
    const buildHistory = (selectedSnapshots: typeof snapshots, observedFrame?: ObservedShareFrame, trendRunIds?: ReadonlySet<string>) => {
      const inputs = buildMentionShareInputs({ project, competitors: [], snapshots: selectedSnapshots, queryTextById })
      // Sorted by answer count, so the cap keeps the most-named. On a large
      // portfolio the full list runs to thousands of names.
      const allObservedNames = observedCompetitorNames(selectedSnapshots)
      const history = buildCompetitorLandscapeHistory({
        project: projectIdentity,
        pinned,
        classifications,
        // Share of voice needs one query class behind it. `all` pools branded
        // and non-brand, so withhold the ratio and publish the counts instead.
        shareOfVoiceEligible: filters.queryClass !== undefined && filters.queryClass !== 'all',
        ...(filters.answers === 'not-mentioned' ? { shareOfVoiceUnavailableReason: 'answer-selection' as const } : {}),
        ...(observedFrame ? { observedFrame } : {}),
        snapshots: mapHistorySnapshots(selectedSnapshots, i => inputs.snapshots[i]!.projectMentioned, trendRunIds),
      })
      return {
        observedNames: allObservedNames.slice(0, COMPETITOR_LANDSCAPE_OBSERVED_NAME_LIMIT),
        observedNamesTotal: allObservedNames.length,
        ...history,
        pinned: history.pinned.map(row => ({ ...row, label: competitorNames.of(row.domain) })),
        observed: history.observed.map(row => ({ ...row, label: competitorNames.of(row.domain) })),
      }
    }
    const countTrendCheck = (checkSnapshots: typeof snapshots) => buildCompetitorLandscapeHistory({
      project: projectIdentity,
      pinned,
      classifications,
      // Independent per-check evidence counts (answeredResults, sourceResults, citationCount).
      // Mention counts and shareOfVoice come from mentionsByRun and the window's frame.
      shareOfVoiceEligible: false,
      sampleUrlLimit: 0,
      snapshots: mapHistorySnapshots(checkSnapshots, () => false),
    })
    /** Every query with an answer that named this competitor and not the project, by the same matches as the counts. */
    const namedInstead = (competitor: string): NonNullable<CompetitorLandscapeResponse['namedInstead']> => {
      const domain = normalizedDomain(competitor) ?? competitor
      // These are the names it looks for. An empty list for any other would say no answer named it.
      const competitorDomains = [
        ...pinned.map(pin => pin.domain),
        ...storedDirectCompetitorDomains(classifications),
        ...[...(advanced?.runScopes.values() ?? [])].flatMap(scope => scope.competitors.map(pin => pin.domain)),
      ]
      if (!competitorDomains.some(known => normalizedDomain(known) === domain)) throw notFound('Competitor', domain)
      const inputs = buildMentionShareInputs({ project, competitors: [], snapshots, queryTextById })
      const history = buildCompetitorLandscapeHistory({
        project: projectIdentity,
        pinned,
        classifications,
        shareOfVoiceEligible: false,
        sampleUrlLimit: 0,
        // It keeps names by run. Here each answer is its own run.
        snapshots: mapHistorySnapshots(snapshots, i => inputs.snapshots[i]!.projectMentioned).map(answer => ({ ...answer, trendRunId: answer.id })),
      })
      const byQuery = new Map<string, Set<string>>()
      for (const snapshot of snapshots) {
        const names = history.mentionsByRun?.get(snapshot.id)
        const query = ((snapshot.queryId ? queryTextById.get(snapshot.queryId) : undefined) ?? snapshot.queryText)?.trim()
        if (!query || !names?.has(domain) || names.has(history.project.domain)) continue
        byQuery.set(query, (byQuery.get(query) ?? new Set()).add(snapshot.provider))
      }
      return {
        domain,
        queries: [...byQuery].map(([query, providers]) => ({ query, providers: [...providers].sort(compareStoredIds) }))
          .sort((left, right) => right.providers.length - left.providers.length || compareStoredIds(left.query, right.query)),
      }
    }
    return { project, filters, window, population, snapshots, unknownMentionAnswers, buildHistory, countTrendCheck, namedInstead }
}

/** The scope a landscape read answered for, from its Advanced selection if any. */
function landscapeScope(advanced: ReturnType<typeof selectLandscapePopulation>['advanced']): CompetitorLandscapeResponse['scope'] {
  return advanced?.kind === 'group'
    ? { kind: 'group', groupKey: advanced.groupKey! }
    : advanced?.kind === 'all-markets'
      ? { kind: 'all-markets' }
      : { kind: 'project' }
}

export function readCompetitorLandscape(
  app: Pick<FastifyInstance, 'db'>,
  projectName: string,
  query: RawQuery,
  selection?: { runIds: readonly string[]; snapshotIds?: readonly string[]; autoAdvanced?: boolean },
  identity?: { projectCompetitors?: readonly CompetitorIdentityInput[]; marketNames?: ReadonlyMap<string, string[]> },
): CompetitorLandscapeResponse {
    const { project, filters, window, population, snapshots, unknownMentionAnswers, buildHistory, countTrendCheck, namedInstead } = landscapeContext(app, projectName, query, selection, identity)
    const {
      candidateRuns,
      advanced,
      runById,
      inScope,
      eligibleRuns,
      eligibleSnapshots,
      excludedProbeResults,
      excludedNonCompletedResults,
    } = population
    // The runs whose answers are counted, not every run the window touched: a
    // run with no answer in scope pools nothing.
    const countedRunIds = new Set(snapshots.map(snapshot => snapshot.runId))
    const countedRuns = candidateRuns.filter(run => countedRunIds.has(run.id))
    const runIds = pooledRunIds(countedRuns)
    const newestCheck = latestCheck(countedRuns, advanced)
    const trend = !selection && !identity && !filters.runId && filters.answers !== 'not-mentioned'
      && filters.queryClass && filters.queryClass !== 'all'
      ? trendSweeps(countedRuns, advanced) : undefined
    const { mentionsByRun, ...history } = buildHistory(snapshots, undefined, trend?.runIds)
    const countIncompleteSources = (selectedSnapshots: typeof snapshots) => selectedSnapshots.filter(snapshot => (
      citationMeasured(snapshot)
      && (snapshot.citedDomains.length > 0 || (snapshot.sourceUrls?.length ?? 0) > 0)
      && snapshot.captureStatus !== CitedUrlCaptureStatuses.complete
    )).length
    const incompleteSourceResults = countIncompleteSources(snapshots)
    const observed = history.observed.slice(0, COMPETITOR_LANDSCAPE_RANKED_ROW_LIMIT)
    const otherSources = history.otherSources.slice(0, COMPETITOR_LANDSCAPE_RANKED_ROW_LIMIT)
    const truncated = observed.length !== history.observed.length || otherSources.length !== history.otherSources.length

    let modelComparison: CompetitorLandscapeModelComparison | undefined
    if (filters.groupBy === 'model') {
      // Only observed, eligible models form groups. A configured model or an
      // excluded-only result is not a measured zero. JSON tuple keys prevent
      // equal model IDs under different providers from collapsing together.
      const modelGroups = new Map<string, {
        provider: string
        model: string | null
        snapshots: typeof snapshots
      }>()
      for (const snapshot of snapshots) {
        const model = requestedModel(snapshot.model)
        const key = JSON.stringify([snapshot.provider, model])
        const group = modelGroups.get(key)
        if (group) group.snapshots.push(snapshot)
        else modelGroups.set(key, { provider: snapshot.provider, model, snapshots: [snapshot] })
      }
      const excludedByModel = new Map<string, { probes: number; nonCompleted: number }>()
      for (const snapshot of inScope) {
        if (eligibleRuns.has(snapshot.runId)) continue
        const key = JSON.stringify([snapshot.provider, requestedModel(snapshot.model)])
        const excluded = excludedByModel.get(key) ?? { probes: 0, nonCompleted: 0 }
        if (runById.get(snapshot.runId)?.trigger === 'probe') excluded.probes++
        else excluded.nonCompleted++
        excludedByModel.set(key, excluded)
      }
      const sortedGroups = [...modelGroups.values()].sort((left, right) => (
        compareStoredIds(left.provider, right.provider)
        || (left.model === null ? (right.model === null ? 0 : -1)
          : right.model === null ? 1 : compareStoredIds(left.model, right.model))
      ))
      const groups = sortedGroups.slice(0, COMPETITOR_LANDSCAPE_MODEL_GROUP_LIMIT).map(group => {
        const groupHistory = buildHistory(group.snapshots)
        const groupObserved = groupHistory.observed.slice(0, COMPETITOR_LANDSCAPE_RANKED_ROW_LIMIT)
        const groupOtherSources = groupHistory.otherSources.slice(0, COMPETITOR_LANDSCAPE_RANKED_ROW_LIMIT)
        const excluded = excludedByModel.get(JSON.stringify([group.provider, group.model]))
        return {
          provider: group.provider,
          model: group.model,
          // Requested identity is never substituted for missing served evidence.
          servedModels: classifyModelEvidence(group.snapshots.map(snapshot => snapshot.servedModel)),
          snapshotCount: group.snapshots.length,
          ...groupHistory,
          observed: groupObserved,
          otherSources: groupOtherSources,
          evidence: {
            ...groupHistory.evidence,
            citationMeasuredResults: group.snapshots.filter(citationMeasured).length,
            incompleteSourceResults: countIncompleteSources(group.snapshots),
            excludedProbeResults: excluded?.probes ?? 0,
            excludedNonCompletedResults: excluded?.nonCompleted ?? 0,
          },
          truncated: groupObserved.length !== groupHistory.observed.length
            || groupOtherSources.length !== groupHistory.otherSources.length,
        }
      })
      modelComparison = {
        basis: 'requested-model',
        groups,
        totalGroups: sortedGroups.length,
        truncated: groups.length !== sortedGroups.length,
      }
    }

    const competitorIdentityChangedAt = readCompetitorIdentityChangedAt(app.db, project.id)
    const competitorSetChangedAt = readCompetitorSetChangedAt(app.db, project.id)
    const oldestCountedRunAt = countedRuns.reduce<string | null>((oldest, run) => (
      oldest === null || run.createdAt < oldest ? run.createdAt : oldest
    ), null)
    const competitorListRestated = oldestCountedRunAt !== null
      && [competitorIdentityChangedAt, competitorSetChangedAt].some(changedAt => (
        changedAt !== null && changedAt > oldestCountedRunAt
      ))

    const response: CompetitorLandscapeResponse = {
      window,
      scope: landscapeScope(advanced),
      ...history,
      observed,
      otherSources,
      evidence: {
        ...history.evidence,
        citationMeasuredResults: snapshots.filter(citationMeasured).length,
        incompleteSourceResults,
        excludedProbeResults,
        excludedNonCompletedResults,
      },
      marketState: advanced
        ? { activeRevision: advanced.activeRevision, draft: advanced.draft }
        : null,
      filters: {
        scope: advanced?.kind === 'all-markets' ? 'all-markets' : 'project',
        groupKey: advanced?.kind === 'group' ? advanced.groupKey! : null,
        provider: filters.provider ?? null,
        ...(filters.model !== undefined ? { model: filters.model } : {}),
        ...(filters.groupBy !== undefined ? { groupBy: filters.groupBy } : {}),
        ...(filters.from !== undefined ? { from: filters.from } : {}),
        ...(filters.to !== undefined ? { to: filters.to } : {}),
        queryClass: filters.queryClass ?? 'all',
        location: filters.location ?? null,
        runId: filters.runId ?? null,
        ...(filters.answers === undefined ? {} : { answers: filters.answers }),
      },
      truncated,
      runCount: countedRuns.length,
      runIds,
      ...(newestCheck ? { latestCheck: newestCheck } : {}),
      countUnits: COMPETITOR_LANDSCAPE_COUNT_UNITS,
      competitorIdentityChangedAt,
      competitorSetChangedAt,
      competitorListRestated,
      ...(filters.answers !== 'not-mentioned' ? {} : {
        answerSelection: { answers: filters.answers, populationSize: eligibleSnapshots.length, answerCount: snapshots.length, unknownMentionAnswers },
      }),
      ...(modelComparison ? { modelComparison } : {}),
      ...(filters.namedInstead === undefined ? {} : { namedInstead: namedInstead(filters.namedInstead) }),
    }
    if (trend && history.availability === 'measured') {
      response.trend = landscapeTrend(app.db, population, snapshots, trend, mentionsByRun, countTrendCheck, response)
    }
    return response
}

/** Keep the window's comparison set, including rivals below the display cap.
 * A per-run observed floor or a per-run re-match would change what was counted. */
function landscapeTrend(
  db: DatabaseClient,
  population: ReturnType<typeof selectLandscapePopulation>,
  snapshots: ReturnType<typeof selectLandscapePopulation>['eligibleSnapshots'],
  retained: NonNullable<ReturnType<typeof trendSweeps>>,
  mentionsByRun: ReadonlyMap<string, ReadonlyMap<string, number>> | undefined,
  countCheck: (checkSnapshots: typeof snapshots) => ReturnType<typeof buildCompetitorLandscapeHistory>,
  response: CompetitorLandscapeResponse,
): NonNullable<CompetitorLandscapeResponse['trend']> {
  const frame = new Set([response.project.domain, ...(response.comparison ?? []).map(row => row.domain)])
  const rivals = response.basis === 'tracked' ? response.pinned : response.observed.filter(row => frame.has(row.domain))
  const domains = [response.project.domain, ...rivals.slice(0, COMPETITOR_LANDSCAPE_RANKED_ROW_LIMIT).map(row => row.domain)]
  const definitions = population.advanced ? null : frozenSimpleDefinitions(db, population.project.id, [...retained.runIds])
  const snapshotsByRun = new Map<string, typeof snapshots>()
  for (const snapshot of snapshots) {
    const list = snapshotsByRun.get(snapshot.runId)
    if (list) list.push(snapshot)
    else snapshotsByRun.set(snapshot.runId, [snapshot])
  }

  // A revision alone cannot detect partial coverage or a served model change.
  // Compare the actual slots of this selection, retaining duplicate observations.
  const slots = new Map<string, string[]>()
  const incomplete = new Set<string>()
  for (const snapshot of population.eligibleSnapshots) {
    if (!retained.runIds.has(snapshot.runId)) continue
    const model = requestedModel(snapshot.model)
    const served = snapshot.servedModel?.trim() || null
    if (!snapshot.answerText?.trim() || (!model && !served)) incomplete.add(snapshot.runId)
    const rows = slots.get(snapshot.runId) ?? []
    rows.push(JSON.stringify([
      snapshot.measurementExecutionId, snapshot.queryId, snapshot.queryText,
      snapshot.provider, model, served, snapshot.location,
    ]))
    slots.set(snapshot.runId, rows)
  }

  function memberKey(run: typeof runs.$inferSelect): string | null {
    if (incomplete.has(run.id) || run.status !== RunStatuses.completed) return null
    const coverage = [run.queryBasketRevision, run.location, slots.get(run.id)?.sort()]
    if (population.advanced) {
      if (!run.measurementPlanVersionId || !run.measurementExecutionIdentity?.checksum) return null
      return JSON.stringify([run.measurementPlanVersionId, run.measurementExecutionIdentity.checksum, coverage])
    }
    const definition = definitions?.get(run.id)
    if (!definition?.competitors) return null
    try {
      // Ignore capture time and set ordering. Keep every alias, including competitors'.
      const instrument = canonicalSimpleMeasurementDefinitionJson({ ...definition, capturedAt: '1970-01-01T00:00:00.000Z' })
      return JSON.stringify([instrument, coverage])
    } catch (error) {
      if (error instanceof ZodError) return null
      throw error
    }
  }

  let previous: { key: string; at: string } | null = null
  const points = retained.checks.map(check => {
    const { id: runId, createdAt } = check[0]!
    const counts = new Map<string, number>()
    let mentionCredits = 0
    for (const member of check) {
      for (const [domain, count] of mentionsByRun?.get(member.id) ?? []) {
        if (!frame.has(domain)) continue
        mentionCredits += count
        counts.set(domain, (counts.get(domain) ?? 0) + count)
      }
    }
    const keys = check.map(memberKey)
    const key = mentionCredits && !keys.includes(null) ? JSON.stringify(keys.sort()) : null
    const prior = previous
    const comparableToPrevious = prior !== null && prior.key === key && prior.at < createdAt
      && ![response.competitorIdentityChangedAt, response.competitorSetChangedAt]
        .some(at => at && prior.at < at && at <= createdAt)
    previous = key === null ? null : { key, at: createdAt }
    const checkSnapshots = check.flatMap(member => snapshotsByRun.get(member.id) ?? [])
    const checkHistory = countCheck(checkSnapshots)
    const citationCounts = new Map<string, number>()
    for (const row of [checkHistory.project, ...checkHistory.pinned, ...checkHistory.observed, ...checkHistory.otherSources]) {
      citationCounts.set(row.domain, row.citationCount)
    }
    const brands = domains.map(domain => {
      const mentionCount = counts.get(domain) ?? 0
      const citationCount = citationCounts.get(domain) ?? 0
      return { domain, mentionCount, citationCount, shareOfVoice: percentOf(mentionCount, mentionCredits) }
    })
    return {
      runId,
      createdAt,
      comparableToPrevious,
      mentionCredits,
      answeredResults: checkHistory.evidence.answeredResults,
      sourceResults: checkHistory.evidence.sourceResults,
      citationMeasuredResults: checkSnapshots.filter(citationMeasured).length,
      brands,
      ...(check.length > 1 ? { runIds: check.slice(0, POOLED_RUN_ID_LIMIT).map(run => run.id) } : {}),
    }
  })
  return { truncated: retained.truncated || frame.size > domains.length, points }
}

/** What a share of voice is computed from: one count of the landscape, and the scope it answered for. */
export type LandscapeShareSource = Pick<CompetitorLandscapeResponse, 'basis' | 'availability' | 'reason' | 'scope'> & {
  project: Pick<CompetitorLandscapeResponse['project'], 'shareOfVoice' | 'mentionCount'>
  evidence: Pick<CompetitorLandscapeResponse['evidence'], 'mentionCredits' | 'answeredResults'>
  comparison?: ReadonlyArray<{ domain: string; mentions: number }>
}

/**
 * Brand-mention share for one read and for disjoint slices of it, such as each
 * topic's answers, from ONE read of the stored answers. The whole read picks
 * the competitor frame: the pins, or else the observed competitors that clear
 * the publication floor across the whole read. Every slice is counted against
 * that same frame and never re-applies the floor, so the slices' counts sum to
 * the whole's. A slice with no answers still carries the frame (competitors,
 * basis), with zero counts. Each slice holds ids from `whole`; any other id is
 * not in the read.
 */
export function readCompetitorShareSlices(
  app: Pick<FastifyInstance, 'db'>,
  projectName: string,
  query: RawQuery,
  selection: {
    runIds: readonly string[]
    autoAdvanced?: boolean
    whole: readonly string[]
    slices: ReadonlyMap<string, readonly string[]>
  },
): { whole: LandscapeShareSource; slices: Map<string, LandscapeShareSource> } {
  const { population, snapshots, buildHistory } = landscapeContext(app, projectName, query, {
    runIds: selection.runIds,
    snapshotIds: selection.whole,
    ...(selection.autoAdvanced ? { autoAdvanced: true } : {}),
  })
  const scope = landscapeScope(population.advanced)
  const shareOf = (history: ReturnType<typeof buildHistory>): LandscapeShareSource => ({
    basis: history.basis,
    availability: history.availability,
    reason: history.reason,
    scope,
    project: history.project,
    evidence: history.evidence,
    comparison: history.comparison,
  })
  const whole = buildHistory(snapshots)
  const observedFrame: ObservedShareFrame | undefined = whole.basis === 'tracked'
    ? undefined
    : { basis: whole.basis, domains: whole.comparison.map(row => row.domain) }
  const slices = new Map<string, LandscapeShareSource>()
  for (const [key, ids] of selection.slices) {
    const inSlice = new Set(ids)
    slices.set(key, shareOf(buildHistory(snapshots.filter(snapshot => inSlice.has(snapshot.id)), observedFrame)))
  }
  return { whole: shareOf(whole), slices }
}

export function resolveAdvancedScope(
  app: Pick<FastifyInstance, 'db'>,
  projectId: string,
  kind: AdvancedScope['kind'],
  groupKey: string | undefined,
  candidateRuns: readonly typeof runs.$inferSelect[],
): AdvancedScope {
  const active = activeMeasurementPlan(app.db, projectId)
  if (!active || active.plan.schemaVersion !== 2) {
    throw validationError('Advanced competitor landscapes require an active v2 measurement plan.')
  }
  if (kind === 'group' && (!groupKey || !active.plan.groups.some(group => group.stableKey === groupKey))) {
    throw validationError(`Unknown Advanced Measurement group "${groupKey ?? ''}".`)
  }
  const runScopes = frozenRunScopes(app.db, projectId, kind, groupKey, candidateRuns)
  const activeScope = scopeForFrozenPlan(active.plan, kind, groupKey)
  if (!activeScope) throw validationError('The active Advanced Measurement plan cannot resolve this market scope.')
  const draft = draftRow(app.db, projectId)
  const pendingPins = draft
    ? pendingDraftPins(parseStoredAuthoring(draft.authoringJson), active.plan, kind, groupKey)
    : []
  return {
    kind,
    ...(kind === 'group' ? { groupKey: groupKey! } : {}),
    activePinned: activeScope.competitors,
    pendingPins,
    activeRevision: active.version.revision,
    draft: draft ? {
      etag: measurementDraftEtag(draft.etagVersion),
      pendingCompetitorDomains: pendingPins.map(competitor => competitor.domain),
    } : null,
    runScopes,
  }
}

/**
 * Each run's market scope under the v2 plan version it ran against. Runs with
 * no frozen plan, or a frozen v1 plan, are absent: their answers have no
 * assignment class or market membership to read.
 */
function frozenRunScopes(
  db: DatabaseClient,
  projectId: string,
  kind: AdvancedScope['kind'],
  groupKey: string | undefined,
  candidateRuns: readonly Pick<typeof runs.$inferSelect, 'id' | 'measurementPlanVersionId'>[],
): Map<string, FrozenPlanScope> {
  const planVersionIds = [...new Set(candidateRuns
    .map(run => run.measurementPlanVersionId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0))]
  const historicalVersions = planVersionIds.length === 0
    ? []
    : db.select().from(measurementPlanVersions).where(and(
      eq(measurementPlanVersions.projectId, projectId),
      inArray(measurementPlanVersions.id, planVersionIds),
    )).all()
  const frozenByVersionId = new Map(historicalVersions.map(version => [
    version.id,
    scopeForFrozenPlan(parseStoredMeasurementPlanAnyVersion(version.canonicalJson), kind, groupKey),
  ]))
  const runScopes = new Map<string, FrozenPlanScope>()
  for (const run of candidateRuns) {
    if (!run.measurementPlanVersionId) continue
    const frozen = frozenByVersionId.get(run.measurementPlanVersionId)
    if (frozen) runScopes.set(run.id, frozen)
  }
  return runScopes
}

/**
 * Plan query classes for every answer a v2 run measured, keyed by run id and
 * then by the answer's `measurementExecutionId`. Uses the same all-markets
 * scope as the landscape (every frozen assignment, whatever its group
 * membership), so a class-filtered read of any surface counts the same
 * answers. One execution can carry both classes when two Target usages
 * assign it differently.
 */
export function planQueryClassesByRun(
  db: DatabaseClient,
  projectId: string,
  candidateRuns: readonly Pick<typeof runs.$inferSelect, 'id' | 'measurementPlanVersionId'>[],
): Map<string, ReadonlyMap<string, ReadonlySet<'branded' | 'non-brand'>>> {
  const byRun = new Map<string, ReadonlyMap<string, ReadonlySet<'branded' | 'non-brand'>>>()
  for (const [runId, scope] of frozenRunScopes(db, projectId, 'all-markets', undefined, candidateRuns)) {
    byRun.set(runId, scope.queryClassesByExecution)
  }
  return byRun
}

/**
 * A market reads the usages of the Properties its group holds. All markets
 * reads the whole frozen plan: groups are reporting-only membership, so a
 * Property in no group, or a plan that defines no groups at all, still
 * measured answers under frozen assignment classes. Deriving the plan-wide
 * scope from group membership dropped those answers from every class-filtered
 * read, and rejected a zero-group plan outright.
 */
function scopeForFrozenPlan(
  plan: ReturnType<typeof parseStoredMeasurementPlanAnyVersion>,
  kind: AdvancedScope['kind'],
  groupKey: string | undefined,
): FrozenPlanScope | null {
  if (plan.schemaVersion !== 2) return null
  let groups = plan.groups
  let scopedUsageEdges = plan.usageEdges
  let scopedAssignments = plan.assignments
  if (kind === 'group') {
    groups = plan.groups.filter(group => group.stableKey === groupKey)
    if (groups.length === 0) return null
    const targetKeys = new Set(groups.flatMap(group => group.targetKeys))
    scopedUsageEdges = plan.usageEdges.filter(edge => targetKeys.has(edge.targetKey))
    const scopedUsages = new Set(scopedUsageEdges.map(edge => JSON.stringify([
      edge.executionNodeKey, edge.targetKey, edge.queryId,
    ])))
    scopedAssignments = plan.assignments.filter(assignment => scopedUsages.has(JSON.stringify([
      assignment.executionNodeKey, assignment.targetKey, assignment.queryId,
    ])))
  }
  const executionNodeKeys = new Set([
    ...scopedUsageEdges.map(edge => edge.executionNodeKey),
    ...scopedAssignments.map(assignment => assignment.executionNodeKey),
  ])
  const queryClassesByExecution = new Map<string, Set<'branded' | 'non-brand'>>()
  for (const assignment of scopedAssignments) {
    const classes = queryClassesByExecution.get(assignment.executionNodeKey) ?? new Set<'branded' | 'non-brand'>()
    classes.add(assignment.queryClass)
    queryClassesByExecution.set(assignment.executionNodeKey, classes)
  }
  const targets = measurementPlanV2ReportTargets(plan)
  const readMention = createTargetMentionReader(targets, plan.identities.projectBrand.ownedHosts)
  const targetIdsByExecution = new Map<string, Set<string>>()
  // Every target of the answer participates, even when the selected group
  // contains only one of them. Group membership never turns a named sibling
  // into evidence that nobody was named.
  for (const edge of plan.usageEdges) {
    const ids = targetIdsByExecution.get(edge.executionNodeKey) ?? new Set<string>()
    ids.add(edge.targetKey)
    targetIdsByExecution.set(edge.executionNodeKey, ids)
  }
  // The frozen query each execution asked and the Properties it is branded
  // for, across the whole plan like the targets above. A branded query that
  // names its Property settles an answer that only asks which one was meant;
  // a non-brand query containing the name uses it as a place and settles nothing.
  const queryTextByExecution = new Map(plan.executionNodes.map(node => [node.stableKey, node.queryText]))
  const brandedTargetIdsByExecution = new Map<string, string[]>()
  for (const assignment of plan.assignments) {
    if (assignment.queryClass !== 'branded') continue
    const ids = brandedTargetIdsByExecution.get(assignment.executionNodeKey) ?? []
    ids.push(assignment.targetKey)
    brandedTargetIdsByExecution.set(assignment.executionNodeKey, ids)
  }
  return {
    executionNodeKeys,
    queryClassesByExecution,
    mentioned: (answerText, executionId, citedUrls, wrongSubjectTargetKeys) => {
      const ids = executionId === null ? [] : [...targetIdsByExecution.get(executionId) ?? []]
      const queryText = executionId === null ? undefined : queryTextByExecution.get(executionId)
      const brandedTargetIds = executionId === null ? undefined : brandedTargetIdsByExecution.get(executionId)
      const query = queryText === undefined || brandedTargetIds === undefined ? null : { text: queryText, brandedTargetIds }
      return readMention(answerText, ids, citedUrls, query, wrongSubjectTargetKeys)
    },
    competitors: mergePins(groups.flatMap(group => group.competitors.map(competitor => ({
      domain: competitor.domain,
      label: competitor.label,
      aliases: competitor.aliases,
    })))),
  }
}

function pendingDraftPins(
  authoring: ReturnType<typeof parseStoredAuthoring>,
  activePlan: Extract<ReturnType<typeof parseStoredMeasurementPlanAnyVersion>, { schemaVersion: 2 }>,
  kind: AdvancedScope['kind'],
  groupKey: string | undefined,
): LandscapePin[] {
  const groups = kind === 'group'
    ? authoring.groups.filter(group => group.stableKey === groupKey)
    : authoring.groups
  const activeGroups = new Map(activePlan.groups.map(group => [group.stableKey, group]))
  return mergePins(...groups.map(group => {
    const activeDomains = new Set((activeGroups.get(group.stableKey)?.competitors ?? [])
      .map(competitor => normalizedDomain(competitor.domain))
      .filter((domain): domain is string => domain !== null))
    return group.competitors.flatMap(competitor => {
      const domain = normalizedDomain(competitor.domain)
      if (!domain || activeDomains.has(domain)) return []
      return [{
        domain: competitor.domain,
        label: competitor.label,
        aliases: competitor.aliases,
      }]
    })
  }))
}

export function snapshotMatchesFilters(input: {
  snapshot: {
    runId?: string
    queryId: string | null
    queryText: string | null
    provider: string
    model: string | null
    location: string | null
    requestedContext: { label: string } | null
    measurementExecutionId: string | null
  }
  filters: { provider?: string; model?: string; location?: string; queryClass?: CompetitorLandscapeQueryClass }
  advanced: AdvancedScope | null
  queryTextById: ReadonlyMap<string, string>
  queryClassifier: ((queryText: string | null | undefined) => 'branded' | 'non-brand') | null
}): boolean {
  const { snapshot, filters, advanced, queryTextById, queryClassifier } = input
  if (filters.provider && snapshot.provider !== filters.provider) return false
  if (filters.model !== undefined && requestedModel(snapshot.model) !== filters.model) return false
  // An engine that ignores the place it was asked for keeps no place of its own. Its answer still
  // belongs to the place asked for, as in the visibility report.
  if (filters.location && !locationMatches(snapshot.location ?? snapshot.requestedContext?.label ?? null, { kind: 'exact', value: filters.location })) return false
  if (advanced) {
    const frozen = advanced.runScopes.get((snapshot as { runId?: string }).runId ?? '')
    if (!frozen || !snapshot.measurementExecutionId || !frozen.executionNodeKeys.has(snapshot.measurementExecutionId)) return false
    if (filters.queryClass && filters.queryClass !== 'all') {
      // One question can have different classes on different Target/context
      // usages. Its frozen execution identity survives query deletion and must
      // not inherit a sibling usage's class through query ID or text fallback.
      const queryClasses = frozen.queryClassesByExecution.get(snapshot.measurementExecutionId)
      if (!queryClasses?.has(filters.queryClass)) return false
    }
    return true
  }
  if (filters.queryClass && filters.queryClass !== 'all') {
    if (!queryClassifier) return false
    const queryText = (snapshot.queryId ? queryTextById.get(snapshot.queryId) : undefined) ?? snapshot.queryText
    // A missing legacy question proves neither query class. Keep its evidence
    // in All, but do not turn an unavailable question into a non-brand result.
    if (!queryText?.trim()) return false
    if (queryClassifier(queryText) !== filters.queryClass) return false
  }
  return true
}

function requestedModel(model: string | null): string | null {
  return model?.trim() || null
}

function normalizedDomain(value: string): string | null {
  return registrableDomain(value) || hostOf(value)
}

function mergePins(
  ...collections: ReadonlyArray<ReadonlyArray<LandscapePin>>
): LandscapePin[] {
  const result: LandscapePin[] = []
  const indexByDomain = new Map<string, number>()
  for (const candidate of collections.flat()) {
    const domain = normalizedDomain(candidate.domain)
    if (!domain) continue
    const existingIndex = indexByDomain.get(domain)
    if (existingIndex === undefined) {
      indexByDomain.set(domain, result.length)
      result.push({ ...candidate, aliases: [...candidate.aliases] })
      continue
    }
    const existing = result[existingIndex]!
    result[existingIndex] = {
      ...existing,
      // Keep the first identity as the display identity, but preserve every
      // market's names for answer-text matching after eTLD+1 deduplication.
      aliases: [...new Set([
        ...existing.aliases,
        ...(candidate.labelSource === 'domain' ? [] : [candidate.label]),
        ...candidate.aliases,
      ])],
    }
  }
  return result
}
