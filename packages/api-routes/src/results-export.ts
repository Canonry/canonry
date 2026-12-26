import { and, asc, eq, gte, lte } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { queries, querySnapshots, runs } from '@canonry/canonry-db'
import {
  citationStateToCited,
  compileQueryClassifier,
  effectiveBrandNames,
  OutcomeStatuses,
  parseInclusiveEndMs,
  QueryClasses,
  queryClassFilterSchema,
  readCitationState,
  RunKinds,
  runStatusSchema,
  runTriggerSchema,
  validationError,
  type QueryClassFilter,
  type ResultsExportDto,
  type ResultsExportFormat,
  type ResultsExportRecord,
} from '@canonry/canonry-contracts'
import { planQueryClassesByRun } from './competitor-landscape.js'
import { notProbeRun, resolveProject } from './helpers.js'
import { withFeatureOutcome } from './feature-outcome.js'
import { activeMeasurementPlan } from './measurement-overview.js'
import { readStoredEvidence } from './stored-evidence.js'

const CSV_COLUMNS = [
  'export_schema_version',
  'project_id',
  'project_name',
  'project_display_name',
  'canonical_domain',
  'run_id',
  'run_kind',
  'run_status',
  'run_trigger',
  'run_created_at',
  'run_started_at',
  'run_finished_at',
  'snapshot_id',
  'snapshot_created_at',
  'query_id',
  'query',
  'provider',
  'model',
  'location',
  'citation_state',
  'cited',
  'answer_mentioned',
  'mention_state',
  'cited_domains_json',
  'cited_urls_json',
  'capture_status',
  'source_count',
  'resolved_count',
  'capture_version',
  'competitor_overlap_json',
  'recommended_competitors_json',
  'answer_text',
  'grounding_sources_json',
  'search_queries_json',
  // Vendor-neutral evidence (search answer services); empty for engines.
  'answer_evidence_json',
  // Sentiment's identity verdicts, appended so earlier columns keep their
  // positions: `wrong-subject` or empty (Simple), and the Properties judged
  // wrong-subject (Advanced).
  'mention_identity',
  'wrong_subject_target_keys_json',
] as const

function parseFormat(value: string | undefined): ResultsExportFormat | null {
  if (value === undefined || value === '' || value === 'json') return 'json'
  if (value === 'csv') return 'csv'
  return null
}

function parseIncludeProbes(value: string | undefined): boolean | null {
  if (value === undefined || value === '') return false
  if (value === 'true' || value === '1') return true
  if (value === 'false' || value === '0') return false
  return null
}

function parseQueryClass(value: string | undefined): QueryClassFilter | undefined {
  if (value === undefined || value === '') return undefined
  const parsed = queryClassFilterSchema.safeParse(value)
  if (!parsed.success) {
    throw validationError('"queryClass" must be "all", "branded", or "non-brand"')
  }
  return parsed.data
}

function parseDateBounds(since: string | undefined, until: string | undefined): {
  sinceIso: string | null
  untilIso: string | null
} {
  let sinceIso: string | null = null
  let untilIso: string | null = null

  if (since !== undefined && since !== '') {
    const ms = Date.parse(since)
    if (Number.isNaN(ms)) throw validationError('"since" must be an ISO 8601 date/time')
    sinceIso = new Date(ms).toISOString()
  }
  if (until !== undefined && until !== '') {
    const ms = parseInclusiveEndMs(until)
    if (ms === null) throw validationError('"until" must be an ISO 8601 date/time')
    untilIso = new Date(ms).toISOString()
  }
  if (sinceIso !== null && untilIso !== null && untilIso < sinceIso) {
    throw validationError('"until" must be on or after "since"')
  }
  return { sinceIso, untilIso }
}

function recordMentionState(answerMentioned: boolean | null): ResultsExportRecord['mentionState'] {
  if (answerMentioned === null) return null
  return answerMentioned ? 'mentioned' : 'not-mentioned'
}

function spreadsheetSafe(value: string): string {
  return /^[\t\r ]*[=+\-@]/.test(value) ? `'${value}` : value
}

function csvCell(value: string | number | boolean | null): string {
  if (value === null) return ''
  const text = typeof value === 'string' ? spreadsheetSafe(value) : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function renderResultsExportCsv(report: ResultsExportDto): string {
  const rows = report.records.map(record => [
    report.schemaVersion,
    report.project.id,
    report.project.name,
    report.project.displayName,
    report.project.canonicalDomain,
    record.runId,
    record.runKind,
    record.runStatus,
    record.runTrigger,
    record.runCreatedAt,
    record.runStartedAt,
    record.runFinishedAt,
    record.snapshotId,
    record.snapshotCreatedAt,
    record.queryId,
    record.query,
    record.provider,
    record.model,
    record.location,
    record.citationState,
    record.cited,
    record.answerMentioned,
    record.mentionState,
    JSON.stringify(record.citedDomains),
    JSON.stringify(record.citedUrls),
    record.captureStatus,
    record.sourceCount,
    record.resolvedCount,
    record.captureVersion,
    JSON.stringify(record.competitorOverlap),
    JSON.stringify(record.recommendedCompetitors),
    record.answerText,
    JSON.stringify(record.groundingSources),
    JSON.stringify(record.searchQueries),
    record.answerEvidence ? JSON.stringify(record.answerEvidence) : null,
    record.mentionIdentity,
    JSON.stringify(record.wrongSubjectTargetKeys),
  ].map(csvCell).join(','))
  return [CSV_COLUMNS.join(','), ...rows].join('\r\n') + '\r\n'
}

function filenameFor(projectName: string, format: ResultsExportFormat): string {
  const safeName = projectName.replace(/[^\w.-]+/g, '_') || 'project'
  const date = new Date().toISOString().slice(0, 10)
  return `canonry-results-${safeName}-${date}.${format}`
}

export async function resultsExportRoutes(app: FastifyInstance) {
  app.get<{
    Params: { name: string }
    Querystring: { format?: string; since?: string; until?: string; includeProbes?: string; queryClass?: string }
  }>('/projects/:name/results/export', async (request, reply) => withFeatureOutcome(app, { feature: 'exports', operation: 'export' }, async (settle) => {
    const project = resolveProject(app.db, request.params.name)
    const format = parseFormat(request.query.format)
    if (format === null) throw validationError('"format" must be "json" or "csv"')
    const includeProbes = parseIncludeProbes(request.query.includeProbes)
    if (includeProbes === null) throw validationError('"includeProbes" must be "true" or "false"')
    const queryClass = parseQueryClass(request.query.queryClass)
    const { sinceIso, untilIso } = parseDateBounds(request.query.since, request.query.until)
    const filterByClass = queryClass === QueryClasses.branded || queryClass === QueryClasses['non-brand']
    const isAdvancedV2 = filterByClass
      ? activeMeasurementPlan(app.db, project.id)?.plan.schemaVersion === 2
      : false
    const queryClassifier = filterByClass && !isAdvancedV2
      ? compileQueryClassifier(effectiveBrandNames(project))
      : null
    if (filterByClass && !isAdvancedV2 && !queryClassifier) {
      throw validationError(
        `Query class "${queryClass}" needs a brand name or alias on this project. Add one, or omit queryClass to export all saved answers.`,
      )
    }

    const conditions = [
      eq(runs.projectId, project.id),
      eq(runs.kind, RunKinds['answer-visibility']),
      ...(includeProbes ? [] : [notProbeRun()]),
      ...(sinceIso ? [gte(runs.createdAt, sinceIso)] : []),
      ...(untilIso ? [lte(runs.createdAt, untilIso)] : []),
    ]
    // The whole result set is materialized in memory (rows + per-row
    // rawResponse parse) — no pagination or streaming. Single-tenant scale
    // keeps this small today; past ~100k snapshots this endpoint needs a
    // streamed/row-windowed rewrite before it needs anything else.
    const rows = app.db
      .select({
        runId: runs.id,
        runMeasurementPlanVersionId: runs.measurementPlanVersionId,
        runStatus: runs.status,
        runTrigger: runs.trigger,
        runCreatedAt: runs.createdAt,
        runStartedAt: runs.startedAt,
        runFinishedAt: runs.finishedAt,
        snapshotId: querySnapshots.id,
        snapshotCreatedAt: querySnapshots.createdAt,
        measurementExecutionId: querySnapshots.measurementExecutionId,
        queryId: querySnapshots.queryId,
        queryText: querySnapshots.queryText,
        currentQuery: queries.query,
        provider: querySnapshots.provider,
        model: querySnapshots.model,
        location: querySnapshots.location,
        citationState: querySnapshots.citationState,
        retrievalStatus: querySnapshots.retrievalStatus,
        answerMentioned: querySnapshots.answerMentioned,
        mentionIdentity: querySnapshots.mentionIdentity,
        wrongSubjectTargetKeys: querySnapshots.wrongSubjectTargetKeys,
        citedDomains: querySnapshots.citedDomains,
        citedUrls: querySnapshots.citedUrls,
        captureStatus: querySnapshots.captureStatus,
        sourceCount: querySnapshots.sourceCount,
        resolvedCount: querySnapshots.resolvedCount,
        captureVersion: querySnapshots.captureVersion,
        competitorOverlap: querySnapshots.competitorOverlap,
        recommendedCompetitors: querySnapshots.recommendedCompetitors,
        answerText: querySnapshots.answerText,
        rawResponse: querySnapshots.rawResponse,
        answerEvidence: querySnapshots.answerEvidence,
      })
      .from(querySnapshots)
      .innerJoin(runs, eq(querySnapshots.runId, runs.id))
      .leftJoin(queries, eq(querySnapshots.queryId, queries.id))
      .where(and(...conditions))
      .orderBy(asc(runs.createdAt), asc(runs.id), asc(querySnapshots.createdAt), asc(querySnapshots.id))
      .all()

    const filteredRows = !filterByClass
      ? rows
      : isAdvancedV2
        ? (() => {
          const runById = new Map<string, { id: string; measurementPlanVersionId: string | null }>()
          for (const row of rows) {
            if (!runById.has(row.runId)) {
              runById.set(row.runId, { id: row.runId, measurementPlanVersionId: row.runMeasurementPlanVersionId })
            }
          }
          const planClasses = planQueryClassesByRun(app.db, project.id, [...runById.values()])
          return rows.filter(row => (
            row.measurementExecutionId !== null
            && planClasses.get(row.runId)?.get(row.measurementExecutionId)?.has(queryClass) === true
          ))
        })()
        : rows.filter(row => {
          const queryText = (row.queryId ? row.currentQuery : null) ?? row.queryText
          if (!queryText?.trim()) return false
          return queryClassifier!.classify(queryText) === queryClass
        })

    const records: ResultsExportRecord[] = filteredRows.map(row => {
      const evidence = readStoredEvidence(row.rawResponse)
      const citationState = readCitationState(row)
      return {
        runId: row.runId,
        runKind: RunKinds['answer-visibility'],
        runStatus: runStatusSchema.parse(row.runStatus),
        runTrigger: runTriggerSchema.parse(row.runTrigger),
        runCreatedAt: row.runCreatedAt,
        runStartedAt: row.runStartedAt,
        runFinishedAt: row.runFinishedAt,
        snapshotId: row.snapshotId,
        snapshotCreatedAt: row.snapshotCreatedAt,
        queryId: row.queryId,
        query: row.queryText ?? row.currentQuery,
        provider: row.provider,
        model: row.model,
        location: row.location,
        citationState,
        cited: citationStateToCited(citationState),
        // The stored mention, which already leaves out a name match that
        // sentiment judged wrong-subject (`refreshSnapshotMentionIdentity`);
        // the two verdict fields say which answers that applied to.
        answerMentioned: row.answerMentioned,
        mentionState: recordMentionState(row.answerMentioned),
        mentionIdentity: row.mentionIdentity ?? null,
        wrongSubjectTargetKeys: row.wrongSubjectTargetKeys ?? [],
        citedDomains: row.citedDomains,
        citedUrls: row.citedUrls,
        captureStatus: row.captureStatus,
        sourceCount: row.sourceCount,
        resolvedCount: row.resolvedCount,
        captureVersion: row.captureVersion,
        competitorOverlap: row.competitorOverlap,
        recommendedCompetitors: row.recommendedCompetitors,
        answerText: row.answerText,
        groundingSources: evidence.groundingSources,
        searchQueries: evidence.searchQueries,
        answerEvidence: row.answerEvidence ?? null,
      }
    })

    const dto: ResultsExportDto = {
      schemaVersion: 'canonry.results-export/v1',
      generatedAt: new Date().toISOString(),
      project: {
        id: project.id,
        name: project.name,
        displayName: project.displayName,
        canonicalDomain: project.canonicalDomain,
        country: project.country,
        language: project.language,
      },
      filters: {
        since: request.query.since || null,
        until: request.query.until || null,
        includeProbes,
        ...(queryClass !== undefined ? { queryClass } : {}),
      },
      recordCount: records.length,
      records,
    }

    reply.header('Content-Disposition', `attachment; filename="${filenameFor(project.name, format)}"`)
    reply.header('Cache-Control', 'private, no-store')
    reply.header('X-Content-Type-Options', 'nosniff')
    // Serialized here, exactly as Fastify would, so the export's size is known.
    const body = format === 'csv' ? renderResultsExportCsv(dto) : JSON.stringify(dto)
    settle({ status: OutcomeStatuses.succeeded, counts: { rows: records.length, bytes: Buffer.byteLength(body) } })
    reply.type(format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8')
    return reply.send(body)
  }))
}
