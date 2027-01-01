import crypto from 'node:crypto'
import {
  MeasurementEvidenceShapes,
  MentionIdentities,
  OperationAccesses,
  type OperationAccess,
  formatPercent,
  measurementChangesQuerySchema,
  measurementDataQualityQuerySchema,
  measurementDraftCollectionQuerySchema,
  measurementDiscoveryRequestSchema,
  measurementDiscoveryRuleSchema,
  measurementOverviewQuerySchema,
  measurementPlanDeactivateRequestSchema,
  measurementPlanInputSchema,
  measurementPortfolioSummaryQuerySchema,
  measurementPropertyCompetitorsQuerySchema,
  CITATION_NOT_MEASURED_REASON,
  citationNotMeasuredLabel,
  unattributedAnswersLabel,
  uncheckedSourcesLabel,
  UNATTRIBUTED_MENTION_REASON,
  type MeasurementAnswerEvidence,
  type MeasurementAttributionEvidence,
  type MeasurementOtherQueryCitation,
  type MeasurementDiscoveryRequest,
  type MeasurementDiscoveryRule,
  type MeasurementEvidenceShape,
  type MeasurementOverviewResponse,
  type MeasurementPlanInput,
  type MeasurementPropertyEvidenceResponse,
  type MeasurementQueryClassFilter,
  type MetricValue,
  measurementPropertyQuestionsQuerySchema,
  measurementQuestionResultQuerySchema,
  measurementQuerySetUpsertRequestSchema,
  measurementQueryTemplateApplyRequestSchema,
  measurementQueryTemplateUpsertRequestSchema,
  visibilityReportRequestSchema,
  queryTrackingPreviewRequestSchema,
  queryTrackingCommitRequestSchema,
} from '@canonry/canonry-contracts'
import { z } from 'zod'
import { CliError, isMachineFormat, parseCliInput, systemError } from '../cli-error.js'
import { readInputDocument, readInputText } from '../cli-input.js'
import { emitJsonlPage, printJson } from '../cli-output.js'
import { createApiClient } from '../client.js'
import { measurementDraftOperationSchema, runMeasurementDraftAction } from '../measurement-draft-actions.js'

function readPlan(source: string): MeasurementPlanInput {
  const what = 'The measurement plan'
  const document = readInputDocument(source, what, source.endsWith('.json') ? 'json' : 'yaml')
  return parseCliInput(measurementPlanInputSchema, document, what, { source })
}

function readDiscoveryRule(source: string): MeasurementDiscoveryRule {
  const what = 'The discovery rule'
  const document = readInputDocument(source, what, source.endsWith('.json') ? 'json' : 'yaml')
  return parseCliInput(measurementDiscoveryRuleSchema, document, what, { source })
}

/**
 * A compact, file-driven surface for Advanced Measurement operations that are
 * too structured to express safely as a long list of shell flags. Its JSON
 * response is the API response unchanged, so agents can use it as an API
 * replacement without post-processing.
 */
export const ADVANCED_MEASUREMENT_OPERATIONS = [
  'visibility',
  'query-workspace',
  'query-preview',
  'query-commit',
  'setup',
  'overview',
  'portfolio-summary',
  'property-questions',
  'question-result',
  'property-competitors',
  'changes',
  'data-quality',
  'draft',
  'draft-targets',
  'draft-assignments',
  'draft-groups',
  'draft-action',
  'deactivate',
  'query-sets',
  'query-set-get',
  'query-set-upsert',
  'query-set-delete',
  'query-templates',
  'query-template-upsert',
  'query-template-delete',
  'query-template-apply',
] as const

export type AdvancedMeasurementOperation = (typeof ADVANCED_MEASUREMENT_OPERATIONS)[number]

/**
 * Each Advanced operation's CLI access: the most any API call it makes does,
 * as the API classifies the route. `measurement-plan advanced` resolves its
 * access from this per call, so a stored read such as `overview` is not
 * refused as a write by `--fields` or `--stored-only`. `draft-action` runs
 * whichever action its input names, previews included, and the input is read
 * only when the command runs, so it carries the most any action does.
 * `test/measurement-plan-access.test.ts` checks every entry against the
 * routes the client sends.
 */
export const ADVANCED_MEASUREMENT_OPERATION_ACCESS: Readonly<Record<AdvancedMeasurementOperation, OperationAccess>> = Object.freeze({
  'visibility': OperationAccesses.stored,
  'query-workspace': OperationAccesses.stored,
  // Reviews a change against the stored workspace; only query-commit writes.
  'query-preview': OperationAccesses.stored,
  'query-commit': OperationAccesses.write,
  'setup': OperationAccesses.stored,
  'overview': OperationAccesses.stored,
  'portfolio-summary': OperationAccesses.stored,
  'property-questions': OperationAccesses.stored,
  'question-result': OperationAccesses.stored,
  'property-competitors': OperationAccesses.stored,
  'changes': OperationAccesses.stored,
  'data-quality': OperationAccesses.stored,
  'draft': OperationAccesses.stored,
  'draft-targets': OperationAccesses.stored,
  'draft-assignments': OperationAccesses.stored,
  'draft-groups': OperationAccesses.stored,
  'draft-action': OperationAccesses.write,
  'deactivate': OperationAccesses.write,
  'query-sets': OperationAccesses.stored,
  'query-set-get': OperationAccesses.stored,
  'query-set-upsert': OperationAccesses.write,
  'query-set-delete': OperationAccesses.write,
  'query-templates': OperationAccesses.stored,
  'query-template-upsert': OperationAccesses.write,
  'query-template-delete': OperationAccesses.write,
  'query-template-apply': OperationAccesses.write,
})

const advancedIdempotencyKeySchema = z.string().trim().min(1)
const advancedResourceIdSchema = z.string().trim().min(1)
const advancedEmptyInputSchema = z.object({}).strict()
const advancedQuerySetInputSchema = z.object({ setId: advancedResourceIdSchema }).strict()
const advancedQuerySetUpsertInputSchema = advancedQuerySetInputSchema.extend({
  request: measurementQuerySetUpsertRequestSchema,
}).strict()
const advancedQueryTemplateInputSchema = z.object({ templateId: advancedResourceIdSchema }).strict()
const advancedQueryTemplateUpsertInputSchema = advancedQueryTemplateInputSchema.extend({
  request: measurementQueryTemplateUpsertRequestSchema,
}).strict()
const advancedQueryTemplateApplyInputSchema = advancedQueryTemplateInputSchema.extend({
  request: measurementQueryTemplateApplyRequestSchema,
  idempotencyKey: advancedIdempotencyKeySchema,
}).strict()
const advancedDeactivateInputSchema = z.object({
  request: measurementPlanDeactivateRequestSchema,
  idempotencyKey: advancedIdempotencyKeySchema,
}).strict()

function readAdvancedMeasurementInput(operation: AdvancedMeasurementOperation, source?: string): unknown {
  if (source === undefined) return {}
  return readInputDocument(source, `The ${operation} input`, 'json')
}

const advancedMeasurementCollectionKeys = {
  'draft-targets': 'items',
  'draft-assignments': 'items',
  'draft-groups': 'items',
  'query-sets': 'querySets',
  'query-templates': 'templates',
} as const

function isAdvancedMeasurementCollectionOperation(
  operation: AdvancedMeasurementOperation,
): operation is keyof typeof advancedMeasurementCollectionKeys {
  return operation === 'draft-targets'
    || operation === 'draft-assignments'
    || operation === 'draft-groups'
    || operation === 'query-sets'
    || operation === 'query-templates'
}

function emitAdvancedMeasurementJsonl(operation: AdvancedMeasurementOperation, result: unknown): boolean {
  if (!isAdvancedMeasurementCollectionOperation(operation) || typeof result !== 'object' || result === null || Array.isArray(result)) return false
  const collectionKey = advancedMeasurementCollectionKeys[operation]
  const envelope = result as Record<string, unknown>
  const candidateRows = envelope[collectionKey]
  if (!Array.isArray(candidateRows)) return false
  const context: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(envelope)) {
    if (key !== collectionKey) context[key] = value
  }
  emitJsonlPage({ kind: 'measurement-advanced-header', operation, ...context }, candidateRows)
  return true
}

/** Execute one Advanced Measurement API operation through the public client. */
export async function runAdvancedMeasurementOperation(
  project: string,
  operation: AdvancedMeasurementOperation,
  source?: string,
  format?: string,
): Promise<void> {
  const input = readAdvancedMeasurementInput(operation, source)
  /** The input checked against the operation's schema; a mismatch refuses with exit 1. */
  const check = <TSchema extends z.ZodType>(schema: TSchema): z.output<TSchema> =>
    parseCliInput(schema, input, `The ${operation} input`, { operation, ...(source === undefined ? {} : { source }) })
  const client = createApiClient()
  let result: unknown

  switch (operation) {
    case 'visibility':
      result = await client.getVisibilityReport(project, check(visibilityReportRequestSchema))
      break
    case 'query-workspace':
      check(advancedEmptyInputSchema)
      result = await client.getQueryTrackingWorkspace(project)
      break
    case 'query-preview':
      result = await client.previewQueryTracking(project, check(queryTrackingPreviewRequestSchema))
      break
    case 'query-commit':
      result = await client.commitQueryTracking(project, check(queryTrackingCommitRequestSchema))
      break
    case 'setup':
      check(advancedEmptyInputSchema)
      result = await client.getMeasurementSetup(project)
      break
    case 'overview': {
      const query = check(measurementOverviewQuerySchema)
      result = await client.getMeasurementOverview(project, { ...query, compact: typeof input === 'object' && input !== null && 'compact' in input ? query.compact : true })
      break
    }
    case 'portfolio-summary': {
      const query = check(measurementPortfolioSummaryQuerySchema)
      result = await client.getMeasurementPortfolioSummary(project, { ...query, compact: typeof input === 'object' && input !== null && 'compact' in input ? query.compact : true })
      break
    }
    case 'property-questions':
      result = await client.getMeasurementPropertyQuestions(project, check(measurementPropertyQuestionsQuerySchema))
      break
    case 'question-result':
      result = await client.getMeasurementQuestionResult(project, check(measurementQuestionResultQuerySchema))
      break
    case 'property-competitors':
      result = await client.getMeasurementPropertyCompetitors(project, check(measurementPropertyCompetitorsQuerySchema))
      break
    case 'changes':
      result = await client.getMeasurementChanges(project, check(measurementChangesQuerySchema))
      break
    case 'data-quality':
      result = await client.getMeasurementDataQuality(project, check(measurementDataQualityQuerySchema))
      break
    case 'draft':
      check(advancedEmptyInputSchema)
      result = await client.getMeasurementPlanDraft(project)
      break
    case 'draft-targets':
      result = await client.getMeasurementDraftTargets(project, check(measurementDraftCollectionQuerySchema))
      break
    case 'draft-assignments':
      result = await client.getMeasurementDraftAssignments(project, check(measurementDraftCollectionQuerySchema))
      break
    case 'draft-groups':
      result = await client.getMeasurementDraftGroups(project, check(measurementDraftCollectionQuerySchema))
      break
    case 'draft-action':
      result = await runMeasurementDraftAction(client, project, check(measurementDraftOperationSchema))
      break
    case 'deactivate': {
      const parsed = check(advancedDeactivateInputSchema)
      result = await client.deactivateMeasurementPlan(project, parsed.request, parsed.idempotencyKey)
      break
    }
    case 'query-sets':
      check(advancedEmptyInputSchema)
      result = await client.listMeasurementQuerySets(project)
      break
    case 'query-set-get': {
      const parsed = check(advancedQuerySetInputSchema)
      result = await client.getMeasurementQuerySet(project, parsed.setId)
      break
    }
    case 'query-set-upsert': {
      const parsed = check(advancedQuerySetUpsertInputSchema)
      result = await client.upsertMeasurementQuerySet(project, parsed.setId, parsed.request)
      break
    }
    case 'query-set-delete': {
      const parsed = check(advancedQuerySetInputSchema)
      result = await client.deleteMeasurementQuerySet(project, parsed.setId)
      break
    }
    case 'query-templates':
      check(advancedEmptyInputSchema)
      result = await client.listMeasurementQueryTemplates(project)
      break
    case 'query-template-upsert': {
      const parsed = check(advancedQueryTemplateUpsertInputSchema)
      result = await client.upsertMeasurementQueryTemplate(project, parsed.templateId, parsed.request)
      break
    }
    case 'query-template-delete': {
      const parsed = check(advancedQueryTemplateInputSchema)
      result = await client.deleteMeasurementQueryTemplate(project, parsed.templateId)
      break
    }
    case 'query-template-apply': {
      const parsed = check(advancedQueryTemplateApplyInputSchema)
      result = await client.applyMeasurementQueryTemplate(project, parsed.templateId, parsed.request, parsed.idempotencyKey)
      break
    }
  }

  if (format === 'jsonl' && emitAdvancedMeasurementJsonl(operation, result)) return
  printJson(result ?? null)
}

export async function showMeasurementPlan(project: string, revision?: number): Promise<void> {
  const client = createApiClient()
  printJson(revision === undefined
    ? await client.getMeasurementPlan(project)
    : await client.getMeasurementPlanVersion(project, revision))
}

export async function listMeasurementPlanVersions(project: string): Promise<void> {
  printJson(await createApiClient().listMeasurementPlanVersions(project))
}

export async function previewMeasurementPlan(project: string, source: string, operation: 'compile-preview' | 'diff-preview'): Promise<void> {
  const plan = readPlan(source)
  const client = createApiClient()
  printJson(operation === 'compile-preview'
    ? await client.compileMeasurementPlanPreview(project, plan)
    : await client.diffMeasurementPlanPreview(project, plan))
}

export async function publishMeasurementPlan(project: string, source: string): Promise<void> {
  const client = createApiClient()
  const plan = readPlan(source)
  const current = await client.getMeasurementPlan(project)
  printJson(await client.publishMeasurementPlan(project, {
    expectedActiveRevision: current.active?.revision ?? null,
    plan,
  }))
}

export async function retireMeasurementPlanSegment(project: string, stableKey: string): Promise<void> {
  printJson(await createApiClient().retireMeasurementPlanSegment(project, stableKey))
}

export interface MeasurementAssignmentApplyOptions {
  groupKeys?: string[]
  targetKeys?: string[]
  queryIds: string[]
  allProperties?: boolean
}

async function measurementAssignmentRequest(project: string, opts: MeasurementAssignmentApplyOptions) {
  const client = createApiClient()
  const current = await client.getMeasurementPlanDraft(project)
  if (!current.draft || !current.etag) {
    throw new CliError({
      code: 'MEASUREMENT_DRAFT_REQUIRED',
      message: `Project "${project}" has no Advanced Measurement draft. Start setup in the dashboard or create a draft first.`,
      details: { project },
    })
  }
  const targetKeys = opts.allProperties
    ? current.draft.authoring.targets
      .filter(target => target.status === 'included')
      .map(target => target.stableKey)
    : opts.targetKeys
  return {
    client,
    request: {
      ...(targetKeys?.length ? { targetKeys } : {}),
      ...(opts.groupKeys?.length ? { groupKeys: opts.groupKeys } : {}),
      queryIds: opts.queryIds,
    },
  }
}

export async function previewMeasurementPlanAssignments(
  project: string,
  opts: MeasurementAssignmentApplyOptions,
): Promise<void> {
  const { client, request } = await measurementAssignmentRequest(project, opts)
  printJson(await client.previewMeasurementDraftAssignments(project, request))
}

/** Preview the exact resolved audience and execution impact before one ETag-bound write. */
export async function applyMeasurementPlanAssignments(
  project: string,
  opts: MeasurementAssignmentApplyOptions,
): Promise<void> {
  const { client, request } = await measurementAssignmentRequest(project, opts)
  const preview = await client.previewMeasurementDraftAssignments(project, request)
  const result = await client.applyMeasurementDraftAssignments(
    project,
    request,
    crypto.randomUUID(),
    preview.draftEtag,
  )
  printJson({ preview, result })
}

/** Preview first, then atomically replace the named questions at that ETag. */
export async function replaceMeasurementPlanAssignments(
  project: string,
  opts: MeasurementAssignmentApplyOptions,
): Promise<void> {
  const { client, request } = await measurementAssignmentRequest(project, opts)
  const preview = await client.previewMeasurementDraftAssignments(project, request)
  const result = await client.replaceMeasurementDraftAssignments(
    project,
    request,
    crypto.randomUUID(),
    preview.draftEtag,
  )
  printJson({ preview, result })
}

function readGroupMembershipCsv(source: string): string {
  return readInputText(source, 'The group membership CSV')
}

export async function previewMeasurementPlanGroups(project: string, source: string): Promise<void> {
  const preview = await createApiClient().previewMeasurementDraftGroupMembership(project, {
    csv: readGroupMembershipCsv(source),
  })
  printJson(preview)
}

export interface MeasurementGroupApplyOptions {
  acceptedRows?: number[]
  acceptAllMatched?: boolean
  acknowledgeSkipped?: boolean
}

/** Re-preview source and bind the confirmed mutation to the returned checksum and ETag. */
export async function applyMeasurementPlanGroups(
  project: string,
  source: string,
  opts: MeasurementGroupApplyOptions,
): Promise<void> {
  const client = createApiClient()
  const csv = readGroupMembershipCsv(source)
  const preview = await client.previewMeasurementDraftGroupMembership(project, { csv })
  if (preview.counts.needsAttention > 0 && !opts.acknowledgeSkipped) {
    throw new CliError({
      code: 'MEASUREMENT_CSV_ROWS_NEED_ATTENTION',
      message: `${preview.counts.needsAttention} CSV rows need attention. Correct them or add --acknowledge-skipped `
        + 'to apply only the selected matched rows.',
      details: { project, needsAttention: preview.counts.needsAttention },
    })
  }
  const acceptedRows = opts.acceptAllMatched
    ? preview.rows.filter(row => row.status === 'matched').map(row => row.dataRow)
    : opts.acceptedRows ?? []
  if (acceptedRows.length === 0) {
    throw new CliError({ code: 'MEASUREMENT_CSV_NO_ROWS_SELECTED', message: 'No matched CSV rows were selected for apply.', details: { project } })
  }
  const result = await client.applyMeasurementDraftGroupMembership(project, {
    csv,
    sourceChecksum: preview.sourceChecksum,
    previewChecksum: preview.previewChecksum,
    acceptedRows,
  }, crypto.randomUUID(), preview.draftEtag)
  printJson({ preview, result })
}

export async function discoverMeasurementTargets(
  project: string,
  sitemapUrl: string,
  ruleSource?: string,
  maxUrls?: number,
): Promise<void> {
  const request: MeasurementDiscoveryRequest = parseCliInput(measurementDiscoveryRequestSchema, {
    sitemapUrl,
    ...(ruleSource === undefined ? {} : { rule: readDiscoveryRule(ruleSource) }),
    ...(maxUrls === undefined ? {} : { maxUrls }),
  }, 'The discovery request')
  printJson(await createApiClient().discoverMeasurementTargets(project, request))
}

export async function showMeasurementReport(
  project: string,
  revision: number,
  queryClass?: MeasurementQueryClassFilter,
): Promise<void> {
  printJson(await createApiClient().getMeasurementReport(project, revision, undefined, queryClass))
}

/**
 * The query population a figure was taken over, as a reader should see it.
 * `all` is the explicit pooled read, so it says so.
 */
function queryClassText(queryClass: MeasurementQueryClassFilter): string {
  switch (queryClass) {
    case 'non-brand': return 'non-brand queries'
    case 'branded': return 'branded queries'
    case 'all': return 'branded and non-brand queries pooled'
  }
}

/**
 * How a metric reads in a terminal. An unavailable one prints its reason and
 * never a percentage: "0%" is a measurement, "not measured" is the absence of
 * one, and the two must not look alike.
 */
const METRIC_REASONS: Record<string, string> = {
  plan_v1: 'not measured (setup update required)',
  no_completed_run: 'not measured (no completed run)',
  no_population: 'not measured (no questions of this type)',
  evidence_incomplete: 'not measured (evidence incomplete)',
  identity_ambiguous: `not measured (${UNATTRIBUTED_MENTION_REASON.toLowerCase()})`,
  not_applicable: 'not measured (not applicable)',
  citation_not_measured: 'not measured (the engines return no sources)',
}

/** Answers a mention rate left out because they could not be tied to one property. */
function unattributedText(metric: MetricValue): string | null {
  return metric.state === 'available' ? unattributedAnswersLabel(metric) : null
}

/**
 * Answers a citation rate left out: those whose source-link capture was
 * incomplete, and those whose engine returns no sources.
 */
function uncheckedText(metric: MetricValue): string | null {
  if (metric.state !== 'available') return null
  const notes = [uncheckedSourcesLabel(metric), citationNotMeasuredLabel(metric)].filter((note): note is string => note !== null)
  return notes.length === 0 ? null : notes.join(' · ')
}

/** A rate followed by the note naming the answers it left out, when there is one. */
function metricWithNote(metric: MetricValue, note: string | null): string {
  return `${metricText(metric)}${note ? ` · ${note}` : ''}`
}

function metricText(metric: MetricValue): string {
  if (metric.state === 'unavailable') return METRIC_REASONS[metric.reason] ?? `not measured (${metric.reason})`
  const percent = formatPercent(metric.value)
  return metric.numerator === undefined || metric.denominator === undefined
    ? percent
    : `${metric.numerator} of ${metric.denominator} (${percent})`
}

export interface MeasurementPropertyOptions {
  targetKey: string
  queryClass?: MeasurementQueryClassFilter
  provider?: string
  location?: string
  runId?: string
  format?: string
}

/**
 * `canonry measurement-plan property <project> --target-key <key>` — one
 * Property out of the scoped overview. `--format json` is byte-for-byte the
 * endpoint's response so an agent can swap the two.
 */
export async function showMeasurementProperty(project: string, opts: MeasurementPropertyOptions): Promise<void> {
  const response = await createApiClient().getMeasurementOverview(project, {
    scope: 'property',
    targetKey: opts.targetKey,
    ...(opts.queryClass === undefined ? {} : { queryClass: opts.queryClass }),
    ...(opts.provider === undefined ? {} : { provider: opts.provider }),
    ...(opts.location === undefined ? {} : { location: opts.location }),
    ...(opts.runId === undefined ? {} : { runId: opts.runId }),
  })

  if (isMachineFormat(opts.format)) {
    printJson(response)
    return
  }
  printMeasurementProperty(response)
}

function printMeasurementProperty(response: MeasurementOverviewResponse): void {
  const row = response.properties.items.at(0)
  const lines: string[] = []
  lines.push(`${response.scope.label} · ${queryClassText(response.queryClass)}`)
  lines.push(`Measurement: ${response.measurement.state}${response.measurement.displayedRunId ? ` · run ${response.measurement.displayedRunId}` : ''}`)
  lines.push('')
  const mention = row ? row.mentionCoverage : response.metrics.mentionCoverage
  const citation = row ? row.citationCoverage : response.metrics.citationCoverage
  lines.push(`Mentioned  ${metricWithNote(mention, unattributedText(mention))}`)
  lines.push(`Cited      ${metricWithNote(citation, uncheckedText(citation))}`)
  if (row && row.flags > 0) lines.push(`Flagged    ${row.flags} ${row.flags === 1 ? 'result needs' : 'results need'} review`)

  if (row && row.providers.length > 0) {
    const engineWidth = 14
    const mentionWidth = 34
    lines.push('')
    lines.push(`${'Engine'.padEnd(engineWidth)}${'Mentioned'.padEnd(mentionWidth)}Cited`)
    for (const provider of row.providers) {
      lines.push(`${provider.provider.padEnd(engineWidth)}${metricText(provider.mentionCoverage).padEnd(mentionWidth)}${metricText(provider.citationCoverage)}`)
      // Each note continues on its own line under its own column (mention
      // under Mentioned, citation under Cited) so the columns stay aligned.
      const providerUnattributed = unattributedText(provider.mentionCoverage)
      if (providerUnattributed) lines.push(`${''.padEnd(engineWidth)}${providerUnattributed}`)
      const providerUnchecked = uncheckedText(provider.citationCoverage)
      if (providerUnchecked) lines.push(`${''.padEnd(engineWidth + mentionWidth)}${providerUnchecked}`)
    }
  }
  console.log(lines.join('\n'))
}

export interface MeasurementPropertyEvidenceOptions {
  targetKey: string
  queryClass?: MeasurementQueryClassFilter
  provider?: string
  location?: string
  runId?: string
  shape?: MeasurementEvidenceShape
  cursor?: string
  limit?: number
  format?: string
}

interface ShapedPage<Row> {
  items: Row[]
  nextCursor: string | null
  totalEstimate?: number
}

type ShapedEvidencePage =
  | ({ shape: typeof MeasurementEvidenceShapes.sources } & ShapedPage<MeasurementAttributionEvidence>)
  | ({ shape: typeof MeasurementEvidenceShapes.answers } & ShapedPage<MeasurementAnswerEvidence>)
  | ({ shape: typeof MeasurementEvidenceShapes['other-queries'] } & ShapedPage<MeasurementOtherQueryCitation>)

/**
 * Which page arrived IS the shape the endpoint served, so the header and the
 * rows under it are read off one value and cannot disagree. Neither page
 * present is a broken contract rather than an empty result, and saying so is
 * the only reading that is not a lie about the measurement.
 */
function shapedPage(response: MeasurementPropertyEvidenceResponse): ShapedEvidencePage {
  if (response.answers !== undefined) return { shape: MeasurementEvidenceShapes.answers, ...response.answers }
  if (response.evidence !== undefined) return { shape: MeasurementEvidenceShapes.sources, ...response.evidence }
  if (response.otherQueries !== undefined) return { shape: MeasurementEvidenceShapes['other-queries'], ...response.otherQueries }
  throw systemError('The measurement property evidence response carried no evidence, answers or otherQueries page.')
}

/**
 * `canonry measurement-plan property-evidence <project> --target-key <key>` —
 * one Property's evidence, cursor-paged exactly like the endpoint.
 */
export async function showMeasurementPropertyEvidence(
  project: string,
  opts: MeasurementPropertyEvidenceOptions,
): Promise<void> {
  const response = await createApiClient().getMeasurementPropertyEvidence(project, {
    targetKey: opts.targetKey,
    ...(opts.queryClass === undefined ? {} : { queryClass: opts.queryClass }),
    ...(opts.provider === undefined ? {} : { provider: opts.provider }),
    ...(opts.location === undefined ? {} : { location: opts.location }),
    ...(opts.runId === undefined ? {} : { runId: opts.runId }),
    ...(opts.shape === undefined ? {} : { shape: opts.shape }),
    ...(opts.cursor === undefined ? {} : { cursor: opts.cursor }),
    ...(opts.limit === undefined ? {} : { limit: opts.limit }),
  })

  if (opts.format === 'jsonl') {
    const page = shapedPage(response)
    // A bare row stream cannot tell an unmeasured Property from a measured one
    // with no evidence, drops the run and cursor a consumer needs to page, and
    // — now that a row can be a URL or a whole answer — cannot say what it is
    // streaming. The header line carries all three; the rows follow unchanged.
    emitJsonlPage({
      kind: 'measurement-property-evidence-header' as const,
      shape: page.shape,
      property: response.property,
      queryClass: response.queryClass,
      measurement: response.measurement,
      totalEstimate: page.totalEstimate ?? null,
      nextCursor: page.nextCursor ?? null,
    }, page.items)
    return
  }
  if (opts.format === 'json') {
    printJson(response)
    return
  }
  printMeasurementPropertyEvidence(response)
}

/**
 * A signal that was never read prints as the absence it is. "no" is a
 * measurement; a bridged or legacy answer with no text to search is not one,
 * and the two must not look alike in a terminal either.
 */
function signalText(signal: boolean | null): string {
  if (signal === null) return 'not measured'
  return signal ? 'yes' : 'no'
}

function printMeasurementPropertyEvidence(response: MeasurementPropertyEvidenceResponse): void {
  const lines: string[] = []
  lines.push(`${response.property.label} — ${response.queryClass} questions`)
  if (response.measurement.state === 'not_measured') {
    // An empty page here is the absence of a measurement, not a measured zero.
    lines.push('Not measured yet. Run a measurement to collect source evidence.')
    console.log(lines.join('\n'))
    return
  }
  const page = shapedPage(response)
  const answerShape = page.shape === MeasurementEvidenceShapes.answers
  const otherQueriesShape = page.shape === MeasurementEvidenceShapes['other-queries']
  lines.push(`Measurement: ${response.measurement.state}${response.measurement.displayedRunId ? ` · run ${response.measurement.displayedRunId}` : ''}`)
  if (page.items.length === 0) {
    // Named for what was looked for. "No source evidence" under the answer
    // shape would report a Property whose answers cited nothing as a Property
    // with no answers at all.
    lines.push(answerShape
      ? 'No answers matched this Property in the displayed run.'
      : otherQueriesShape
        ? 'No answer to another query cited this Property\'s pages in the displayed run.'
        : 'No source evidence matched this Property in the displayed run.')
    console.log(lines.join('\n'))
    return
  }
  lines.push(`${page.items.length} of ${page.totalEstimate ?? page.items.length} ${answerShape || otherQueriesShape ? 'answers' : 'evidence rows'}`)
  if (otherQueriesShape) lines.push('Cited on queries not assigned to this Property; not counted in its rates.')
  lines.push('')
  if (page.shape === MeasurementEvidenceShapes['other-queries']) {
    lines.push(`${'Engine'.padEnd(12)}${'Question'.padEnd(40)}${'Class'.padEnd(11)}${'Assigned to'.padEnd(24)}Pages`)
    for (const item of page.items) {
      lines.push(
        `${item.provider.padEnd(12)}${item.queryText.slice(0, 39).padEnd(40)}${item.queryClass.padEnd(11)}`
        + `${item.assignedTargetKeys.join(', ').slice(0, 23).padEnd(24)}${item.sources.map(source => source.sourceUrl).join(' ')}`,
      )
    }
  } else if (page.shape === MeasurementEvidenceShapes.answers) {
    // Both signals on every row: a single cell that flipped between them would
    // leave a reader unable to tell which one they are looking at.
    lines.push(`${'Engine'.padEnd(12)}${'Question'.padEnd(40)}${'Mentioned'.padEnd(15)}${'Cited'.padEnd(8)}Sources`)
    let differentSubject = 0
    for (const item of page.items) {
      const ruledOut = item.mentionIdentity === MentionIdentities['wrong-subject']
      if (ruledOut) differentSubject++
      lines.push(
        `${item.provider.padEnd(12)}${item.queryText.slice(0, 39).padEnd(40)}`
        + `${signalText(item.mentioned).padEnd(15)}${signalText(item.cited).padEnd(8)}${item.sources.length}`
        + (ruledOut ? '  · different subject' : ''),
      )
    }
    if (differentSubject > 0) {
      lines.push('· different subject: the answer uses this Property\'s name, but sentiment found it is about something else, so it is not counted as mentioned.')
    }
    if (page.items.some(item => item.citationMeasured === false)) {
      lines.push(`Cited "not measured" on an answer whose engine returns no sources: ${CITATION_NOT_MEASURED_REASON}`)
    }
  } else {
    lines.push(`${'Match'.padEnd(14)}${'Engine'.padEnd(12)}${'Question'.padEnd(40)}URL`)
    for (const item of page.items) {
      lines.push(`${item.classification.padEnd(14)}${item.provider.padEnd(12)}${item.queryText.slice(0, 39).padEnd(40)}${item.sourceUrl}`)
    }
  }
  if (page.nextCursor) lines.push(`\nMore rows: --cursor ${page.nextCursor}`)
  console.log(lines.join('\n'))
}
