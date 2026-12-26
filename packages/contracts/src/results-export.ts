import { z } from 'zod'
import {
  citationStateSchema,
  groundingSourceSchema,
  mentionStateSchema,
  runStatusSchema,
  runTriggerSchema,
} from './run.js'
import { citedUrlCaptureStatusSchema } from './cited-urls.js'
import { answerEvidenceSchema } from './answer-evidence.js'
import { mentionIdentitySchema } from './mention-identity.js'
import { queryClassFilterSchema } from './query-class.js'

/** Download format for the historical answer-engine results export. */
export const resultsExportFormatSchema = z.enum(['json', 'csv'])
export type ResultsExportFormat = z.infer<typeof resultsExportFormatSchema>

/**
 * One persisted answer-engine observation, not a recomputed dashboard metric.
 * `answerMentioned: null` and `mentionState: null` preserve the historical
 * "not evaluated" state of legacy snapshots. `citationState: not-measured`
 * with `cited: null` marks an answer whose engine returns no sources; an older
 * row of such an engine stored `not-cited` and exports as `not-measured`
 * (`readCitationState`). `mentionIdentity` and `wrongSubjectTargetKeys` carry
 * sentiment's stored identity verdicts (`countsAsMention`).
 */
export const resultsExportRecordSchema = z.object({
  runId: z.string(),
  runKind: z.literal('answer-visibility'),
  runStatus: runStatusSchema,
  runTrigger: runTriggerSchema,
  runCreatedAt: z.string(),
  runStartedAt: z.string().nullable(),
  runFinishedAt: z.string().nullable(),
  snapshotId: z.string(),
  snapshotCreatedAt: z.string(),
  /** Nullable when a tracked query was removed after this observation. */
  queryId: z.string().nullable(),
  /** Snapshot-time query text, preserving removed queries where available. */
  query: z.string().nullable(),
  provider: z.string(),
  model: z.string().nullable(),
  location: z.string().nullable(),
  citationState: citationStateSchema,
  /** True when cited, false when not cited, null when not measured (an empty CSV cell). */
  cited: z.boolean().nullable(),
  answerMentioned: z.boolean().nullable(),
  // A union keeps OpenAPI generators from dropping `null` on this enum.
  mentionState: z.union([mentionStateSchema, z.null()]),
  /**
   * `wrong-subject` when sentiment found this answer is about another subject
   * that shares the project's name, such as a namesake company.
   * `answerMentioned` is already false for it, as in every other mention read,
   * even when the answer text names the brand. Null when no sentiment verdict
   * changes the mention, and always on an Advanced portfolio answer, whose
   * verdicts are per Property (`wrongSubjectTargetKeys`). Defaults to null in
   * an export written before the field existed.
   */
  mentionIdentity: z.union([mentionIdentitySchema, z.null()]).default(null),
  /**
   * Advanced portfolio answers: the stable keys of the Properties (plan
   * targets) whose latest sentiment verdict on this answer is `wrong-subject`.
   * Their mention figures do not count this answer as naming them.
   * `answerMentioned` is the portfolio brand, which no Property verdict
   * changes. Empty when there is none, and always on a Simple project's
   * answer. Defaults to empty in an export written before the field existed.
   */
  wrongSubjectTargetKeys: z.array(z.string()).default([]),
  citedDomains: z.array(z.string()),
  /** NULL means the snapshot predates cited-URL capture; [] means captured with zero URLs. */
  citedUrls: z.array(z.string()).nullable(),
  captureStatus: z.union([citedUrlCaptureStatusSchema, z.null()]),
  sourceCount: z.number().int().nonnegative().nullable(),
  resolvedCount: z.number().int().nonnegative().nullable(),
  captureVersion: z.number().int().positive().nullable(),
  competitorOverlap: z.array(z.string()),
  recommendedCompetitors: z.array(z.string()),
  answerText: z.string().nullable(),
  groundingSources: z.array(groundingSourceSchema),
  searchQueries: z.array(z.string()),
  /**
   * Vendor-neutral evidence recorded with the answer (search answer
   * services): what `cited` was measured from (`citationBasis`), every source
   * with its relationship, completion, frozen identity and settings, location
   * treatment and the cost basis. Null for engines that record none; absent
   * in exports written before the field existed.
   */
  answerEvidence: answerEvidenceSchema.nullable().optional(),
})
export type ResultsExportRecord = z.infer<typeof resultsExportRecordSchema>

export const resultsExportFiltersSchema = z.object({
  since: z.string().nullable(),
  until: z.string().nullable(),
  includeProbes: z.boolean(),
  /** Query-class filter echoed only when explicitly supplied; omitted otherwise. */
  queryClass: queryClassFilterSchema.optional(),
})
export type ResultsExportFilters = z.infer<typeof resultsExportFiltersSchema>

/** Stable, portable JSON artifact behind the results export. */
export const resultsExportDtoSchema = z.object({
  schemaVersion: z.literal('canonry.results-export/v1'),
  generatedAt: z.string(),
  project: z.object({
    id: z.string(),
    name: z.string(),
    displayName: z.string(),
    canonicalDomain: z.string(),
    country: z.string(),
    language: z.string(),
  }),
  filters: resultsExportFiltersSchema,
  recordCount: z.number().int().nonnegative(),
  records: z.array(resultsExportRecordSchema),
})
export type ResultsExportDto = z.infer<typeof resultsExportDtoSchema>

/** Exact saved runs only. Omitting confirm previews the deletion. */
export const resultsClearRequestSchema = z.object({
  runIds: z.array(z.string().trim().min(1)).max(100).default([]),
  researchRunIds: z.array(z.string().trim().min(1)).max(100).default([]),
  confirm: z.boolean().default(false),
}).strict().superRefine((value, ctx) => {
  if (value.runIds.length + value.researchRunIds.length === 0) ctx.addIssue({ code: 'custom', message: 'Select at least one saved run.' })
  if (new Set(value.runIds).size !== value.runIds.length || new Set(value.researchRunIds).size !== value.researchRunIds.length) ctx.addIssue({ code: 'custom', message: 'Run IDs must be unique.' })
})
export type ResultsClearRequest = z.infer<typeof resultsClearRequestSchema>
export const resultsClearResponseSchema = z.object({
  dryRun: z.boolean(),
  runIds: z.array(z.string()),
  researchRunIds: z.array(z.string()),
  querySnapshots: z.number().int().nonnegative(),
  researchQueries: z.number().int().nonnegative(),
  insights: z.number().int().nonnegative(),
  healthSnapshots: z.number().int().nonnegative(),
})
export type ResultsClearResponse = z.infer<typeof resultsClearResponseSchema>
