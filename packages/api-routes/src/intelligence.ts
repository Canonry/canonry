import { eq, desc, and, inArray, like, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { groupRunsByCreatedAt, insights, healthSnapshots, runs, type DatabaseClient } from '@canonry/canonry-db'
import { notFound, validationError, RunKinds, RunStatuses, InsightActionGroups, insightActionGroupByType, insightSeveritySchema, type InsightDto, type HealthSnapshotDto } from '@canonry/canonry-contracts'
import { notProbeRun, notScopedRun, resolveProject } from './helpers.js'
import { incompleteMeasurementRuns } from './measurement-run-completeness.js'

// Severity ordering for the insights `severity` filter (a MINIMUM-level gate:
// `--severity high` returns high + critical). Mirrors InsightDto['severity'].
const SEVERITY_RANK: Record<InsightDto['severity'], number> = { low: 0, medium: 1, high: 2, critical: 3 }

/** Severities at or above `min`, or throw a validation error for an unknown level. */
function severitiesAtOrAbove(min: string): InsightDto['severity'][] {
  const minimum = insightSeveritySchema.safeParse(min)
  if (!minimum.success) {
    throw validationError(`Invalid severity "${min}". Use one of: low, medium, high, critical.`)
  }
  const floor = SEVERITY_RANK[minimum.data]
  return insightSeveritySchema.options.filter(s => SEVERITY_RANK[s] >= floor)
}

/**
 * Order for every insight list: the newest analysis first. One analysis stamps
 * all of its insights with the same `createdAt`, so within it, insights that
 * need action come before wins to monitor, then the most severe first. Sort is
 * stable, so equal keys keep their stored order.
 */
export function compareInsightsForTriage(a: InsightDto, b: InsightDto): number {
  return b.createdAt.localeCompare(a.createdAt)
    || monitorRank(a) - monitorRank(b)
    || SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]
}

function monitorRank(insight: InsightDto): number {
  return insightActionGroupByType[insight.type] === InsightActionGroups.monitor ? 1 : 0
}

function emptyHealthSnapshot(projectId: string): HealthSnapshotDto {
  return {
    id: `no-data:${projectId}`,
    projectId,
    runId: null,
    overallCitedRate: 0,
    overallMentionRate: 0,
    totalPairs: 0,
    citedPairs: 0,
    citationNotMeasuredPairs: 0,
    mentionedPairs: 0,
    providerBreakdown: {},
    createdAt: '',
    status: 'no-data',
    reason: 'no-runs-yet',
  }
}

export function mapInsightRow(r: typeof insights.$inferSelect): InsightDto {
  return {
    id: r.id,
    projectId: r.projectId,
    runId: r.runId ?? null,
    type: r.type as InsightDto['type'],
    severity: r.severity as InsightDto['severity'],
    title: r.title,
    query: r.query,
    provider: r.provider,
    recommendation: r.recommendation ?? undefined,
    cause: r.cause ?? undefined,
    dismissed: r.dismissed,
    createdAt: r.createdAt,
  }
}

/**
 * Coalesce a persisted providerBreakdown into the current DTO shape. Rows
 * written before the mention columns existed have entries with no
 * `mentionRate` / `mentioned` keys — fill them with 0 so the contract field
 * is always present. Rows written before `citationNotMeasured` existed read 0
 * and keep the cited rate they stored (computed over every pair): history is
 * read as stored, never recomputed.
 */
function coalesceProviderBreakdown(
  breakdown: Record<string, { citedRate: number | null; mentionRate?: number; cited: number; mentioned?: number; total: number; citationNotMeasured?: number }>,
): HealthSnapshotDto['providerBreakdown'] {
  const out = Object.create(null) as HealthSnapshotDto['providerBreakdown']
  for (const [provider, entry] of Object.entries(breakdown)) {
    out[provider] = {
      citedRate: entry.citedRate,
      mentionRate: entry.mentionRate ?? 0,
      cited: entry.cited,
      mentioned: entry.mentioned ?? 0,
      total: entry.total,
      citationNotMeasured: entry.citationNotMeasured ?? 0,
    }
  }
  return out
}

/** Pairs whose engine returned no sources, summed from the stored breakdown. */
function citationNotMeasuredPairsOf(breakdown: HealthSnapshotDto['providerBreakdown']): number {
  return Object.values(breakdown).reduce((sum, entry) => sum + entry.citationNotMeasured, 0)
}

/**
 * One stored health snapshot as its DTO. `overall_cited_rate` is NOT NULL, so
 * a snapshot none of whose pairs carried sources stored 0; it reads as null
 * (not measured), because its breakdown counts every pair as not measured.
 */
function mapHealthSnapshotRow(r: typeof healthSnapshots.$inferSelect): HealthSnapshotDto {
  const providerBreakdown = coalesceProviderBreakdown(r.providerBreakdown)
  const citationNotMeasuredPairs = citationNotMeasuredPairsOf(providerBreakdown)
  return {
    id: r.id,
    projectId: r.projectId,
    runId: r.runId ?? null,
    overallCitedRate: r.totalPairs > 0 && citationNotMeasuredPairs >= r.totalPairs ? null : Number(r.overallCitedRate),
    // Legacy rows (persisted before v80) have NULL mention columns → 0.
    overallMentionRate: r.overallMentionRate == null ? 0 : Number(r.overallMentionRate),
    totalPairs: r.totalPairs,
    citedPairs: r.citedPairs,
    citationNotMeasuredPairs,
    mentionedPairs: r.mentionedPairs ?? 0,
    providerBreakdown,
    createdAt: r.createdAt,
    status: 'ready',
  }
}

/**
 * Combine N healthSnapshot rows (one per fan-out location) into a single
 * project-level health summary. Pairs are summed across rows; provider
 * breakdowns merge by adding `total` and `cited` per provider key.
 *
 * The synthesized row uses the newest createdAt and concatenates the source
 * runIds so consumers can trace back to the underlying runs if needed.
 *
 * For single-location projects (one row in the group), this returns a result
 * identical to `mapHealthSnapshotRow(row)` — no behavior change for the common case.
 */
function aggregateHealthSnapshots(
  projectId: string,
  rows: readonly (typeof healthSnapshots.$inferSelect)[],
): HealthSnapshotDto {
  if (rows.length === 1) return mapHealthSnapshotRow(rows[0]!)

  let totalPairs = 0
  let citedPairs = 0
  let mentionedPairs = 0
  const mergedProviders = Object.create(null) as HealthSnapshotDto['providerBreakdown']
  let newestCreatedAt = ''
  const runIds: string[] = []

  for (const row of rows) {
    totalPairs += row.totalPairs
    citedPairs += row.citedPairs
    // Legacy rows (pre-v80) have NULL mention columns → contribute 0 to the
    // numerator. Cited and mention are merged identically but independently.
    mentionedPairs += row.mentionedPairs ?? 0
    if (row.createdAt > newestCreatedAt) newestCreatedAt = row.createdAt
    if (row.runId) runIds.push(row.runId)
    for (const [provider, entry] of Object.entries(coalesceProviderBreakdown(row.providerBreakdown))) {
      const existing = mergedProviders[provider] ?? { total: 0, cited: 0, mentioned: 0, citedRate: 0, mentionRate: 0, citationNotMeasured: 0 }
      existing.total += entry.total
      existing.cited += entry.cited
      existing.mentioned += entry.mentioned
      existing.citationNotMeasured += entry.citationNotMeasured
      mergedProviders[provider] = existing
    }
  }
  // Compute per-provider rates after summing. Cited and mention are computed
  // separately — neither is derived from the other — and the cited rate is
  // over the pairs whose sources were checked only.
  for (const entry of Object.values(mergedProviders)) {
    const measured = entry.total - entry.citationNotMeasured
    entry.citedRate = measured > 0 ? entry.cited / measured : null
    entry.mentionRate = entry.total > 0 ? entry.mentioned / entry.total : 0
  }
  const citationNotMeasuredPairs = citationNotMeasuredPairsOf(mergedProviders)
  const measuredPairs = totalPairs - citationNotMeasuredPairs
  const overallCitedRate = totalPairs === 0 ? 0 : measuredPairs > 0 ? citedPairs / measuredPairs : null
  const overallMentionRate = totalPairs > 0 ? mentionedPairs / totalPairs : 0

  return {
    // Synthetic id so consumers can tell this is an aggregate; concatenate
    // source runIds for traceability without inventing a new schema column.
    id: `group:${runIds.join(',')}`,
    projectId,
    runId: runIds[0] ?? null,
    overallCitedRate,
    overallMentionRate,
    totalPairs,
    citedPairs,
    citationNotMeasuredPairs,
    mentionedPairs,
    providerBreakdown: mergedProviders,
    createdAt: newestCreatedAt,
    status: 'ready',
  }
}

const hasManifest = sql<number>`${runs.measurementManifest} is not null`
const healthColumns = { row: healthSnapshots, planned: hasManifest }

// Stored analysis may predate the coordinator's check for missing plan slots.
function measuredRows<T extends { row: { runId: string | null }; planned: number }>(db: DatabaseClient, rows: T[]): T[] {
  const plannedIds = new Set<string>()
  for (const { planned, row } of rows) {
    if (planned && row.runId !== null) plannedIds.add(row.runId)
  }
  if (!plannedIds.size) return rows
  const incomplete = incompleteMeasurementRuns(db, [...plannedIds])
  return rows.filter(({ row }) => row.runId === null || !incomplete.has(row.runId))
}

// Apply the history limit after exclusions. Legacy rows with no run stay readable.
function readHealthHistory(db: DatabaseClient, projectId: string, limit: number): HealthSnapshotDto[] {
  const result: HealthSnapshotDto[] = []
  for (let offset = 0; result.length < limit;) {
    const size = offset === 0 ? limit : Math.max(limit - result.length, 16)
    const rows = db.select(healthColumns)
      .from(healthSnapshots)
      .leftJoin(runs, eq(runs.id, healthSnapshots.runId))
      .where(and(
        eq(healthSnapshots.projectId, projectId),
        notScopedRun(),
        or(isNull(healthSnapshots.runId), notProbeRun()),
      ))
      .orderBy(desc(healthSnapshots.createdAt), desc(healthSnapshots.id))
      .limit(size).offset(offset)
      .all()
    for (const { row } of measuredRows(db, rows)) {
      result.push(mapHealthSnapshotRow(row))
      if (result.length === limit) break
    }
    if (rows.length < size) break
    offset += size
  }
  return result
}

// Order by the sweep, not the time its analysis last ran. Selecting the
// timestamp first retains every analyzed location without loading history.
function latestProjectHealth(db: DatabaseClient, projectId: string): HealthSnapshotDto | null {
  const eligible = and(
    eq(runs.projectId, projectId),
    eq(healthSnapshots.projectId, projectId),
    eq(runs.kind, RunKinds['answer-visibility']),
    inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]),
    notProbeRun(),
    notScopedRun(),
  )
  // Fetch one timestamp on the common path. Page back by whole fan-outs if
  // the newest analysis belongs to an incomplete plan.
  let before: string | undefined
  for (;;) {
    const sweepDates = db.selectDistinct({ createdAt: runs.createdAt })
      .from(runs)
      .innerJoin(healthSnapshots, eq(runs.id, healthSnapshots.runId))
      .where(and(eligible, before === undefined ? undefined : lt(runs.createdAt, before)))
      .orderBy(desc(runs.createdAt))
      .limit(before === undefined ? 1 : 16)
    const rows = db.select({ ...healthColumns, createdAt: runs.createdAt })
      .from(runs)
      .innerJoin(healthSnapshots, eq(runs.id, healthSnapshots.runId))
      .where(and(eligible, inArray(runs.createdAt, sweepDates)))
      .orderBy(desc(runs.createdAt), desc(runs.id))
      .all()
    if (rows.length === 0) break
    const group = groupRunsByCreatedAt(measuredRows(db, rows)).at(0)
    if (group) return aggregateHealthSnapshots(projectId, group.map(({ row }) => row))
    before = rows[rows.length - 1]!.createdAt
  }

  // Only snapshots predating run references have no sweep to match.
  const legacy = db.select().from(healthSnapshots)
    .where(and(eq(healthSnapshots.projectId, projectId), isNull(healthSnapshots.runId)))
    .orderBy(desc(healthSnapshots.createdAt))
    .limit(1)
    .get()
  return legacy ? mapHealthSnapshotRow(legacy) : null
}

// Overview already selected its latest, possibly narrowed, non-probe sweep.
export function readLatestHealth(
  db: DatabaseClient, projectId: string, latestGroup: readonly { id: string }[], allowProjectFallback: boolean,
): HealthSnapshotDto | null {
  if (latestGroup.length > 0) {
    const rows = db.select().from(healthSnapshots)
      .where(and(
        eq(healthSnapshots.projectId, projectId),
        inArray(healthSnapshots.runId, latestGroup.map(run => run.id)),
      ))
      .orderBy(desc(healthSnapshots.runId))
      .all()
    if (rows.length > 0) return aggregateHealthSnapshots(projectId, rows)
  }
  return allowProjectFallback ? latestProjectHealth(db, projectId) : null
}

// An explicit run read can inspect even a diagnostic probe or incomplete plan.
export function readInsightRows(db: DatabaseClient, projectId: string, runId?: string, filters: SQL[] = [], showDismissed = false) {
  const rows = db.select({ row: insights, planned: hasManifest })
    .from(insights)
    .leftJoin(runs, eq(runs.id, insights.runId))
    .where(and(
      eq(insights.projectId, projectId),
      showDismissed ? undefined : eq(insights.dismissed, false),
      runId ? eq(insights.runId, runId) : or(isNull(insights.runId), notProbeRun()),
      ...filters,
    ))
    .orderBy(desc(insights.createdAt))
    .all()
  return (runId ? rows : measuredRows(db, rows)).map(({ row }) => row)
}

export async function intelligenceRoutes(app: FastifyInstance) {
  // GET /projects/:name/insights — list insights for a project.
  // Filters (all optional, AND-combined): `type` matches an exact insight type
  // or, with a trailing `*`, a prefix (e.g. `gbp-*`); `severity` is a MINIMUM
  // level (`high` returns high + critical); `limit` caps the (newest-first)
  // result. Server-side so an agent gets exactly what it needs in one call.
  app.get<{
    Params: { name: string }
    Querystring: { dismissed?: string; runId?: string; type?: string; severity?: string; limit?: string }
  }>('/projects/:name/insights', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const conditions: SQL[] = []
    const typeFilter = request.query.type?.trim()
    if (typeFilter) {
      // Insight types are a server-controlled enum of safe identifiers (no LIKE
      // metacharacters), so a raw prefix is sufficient for the `gbp-*` form.
      conditions.push(
        typeFilter.endsWith('*')
          ? like(insights.type, `${typeFilter.slice(0, -1)}%`)
          : eq(insights.type, typeFilter),
      )
    }
    const severityFilter = request.query.severity?.trim()
    if (severityFilter) {
      conditions.push(inArray(insights.severity, severitiesAtOrAbove(severityFilter)))
    }

    let limit: number | undefined
    if (request.query.limit !== undefined) {
      const parsed = Number(request.query.limit)
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw validationError(`Invalid limit "${request.query.limit}". Use a positive integer.`)
      }
      limit = parsed
    }

    const rows = readInsightRows(app.db, project.id, request.query.runId, conditions, request.query.dismissed === 'true')

    let result: InsightDto[] = rows
      .map(mapInsightRow)
      .sort(compareInsightsForTriage)
    if (limit !== undefined) result = result.slice(0, limit)

    return reply.send(result)
  })

  // GET /projects/:name/insights/:id — get a single insight
  app.get<{
    Params: { name: string; id: string }
  }>('/projects/:name/insights/:id', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const row = app.db
      .select()
      .from(insights)
      .where(eq(insights.id, request.params.id))
      .get()

    if (!row || row.projectId !== project.id) {
      throw notFound('Insight', request.params.id)
    }

    return reply.send(mapInsightRow(row))
  })

  // POST /projects/:name/insights/:id/dismiss — dismiss an insight
  app.post<{
    Params: { name: string; id: string }
  }>('/projects/:name/insights/:id/dismiss', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const row = app.db
      .select()
      .from(insights)
      .where(eq(insights.id, request.params.id))
      .get()

    if (!row || row.projectId !== project.id) {
      throw notFound('Insight', request.params.id)
    }

    app.db
      .update(insights)
      .set({ dismissed: true })
      .where(eq(insights.id, request.params.id))
      .run()

    return reply.send({ ok: true })
  })

  // GET /projects/:name/health/latest — latest health snapshot
  app.get<{
    Params: { name: string }
  }>('/projects/:name/health/latest', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    return reply.send(latestProjectHealth(app.db, project.id) ?? emptyHealthSnapshot(project.id))
  })

  // GET /projects/:name/health/history — health snapshot history
  app.get<{
    Params: { name: string }
    Querystring: { limit?: string }
  }>('/projects/:name/health/history', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = request.query.limit ? parseInt(request.query.limit, 10) : NaN
    const limit = Number.isNaN(parsed) ? 30 : Math.min(Math.max(parsed, 1), 100)

    return reply.send(readHealthHistory(app.db, project.id, limit))
  })
}
