import { z } from 'zod'
import { fraction } from './ratio-unit.js'
import { locationContextSchema, providerNameSchema } from './provider.js'
import { measurementStableKeySchema } from './measurement-plan.js'
import {
  measurementCursorPageSchema,
  measurementQueryClassFilterSchema,
  measurementStateSchema,
  measurementV2StableKeySchema,
} from './measurement-plan-v2.js'
import { compareText } from './text-order.js'
import { mentionIdentitySchema } from './mention-identity.js'

/** The five deterministic outcomes produced by sitemap target discovery. */
export const measurementDiscoveryClassificationSchema = z.enum([
  'proposed',
  'alias',
  'shared',
  'unmatched',
  'excluded',
])
export type MeasurementDiscoveryClassification = z.infer<typeof measurementDiscoveryClassificationSchema>

export const measurementDiscoveryReasonSchema = z.enum([
  'primary-match',
  'exact-slug-match',
  'excluded-slug',
  'shared-path',
  'unmatched-path',
  'alias-without-primary',
  /** Not sent any more: every slug gets a key. Older servers still answer with it. */
  'unsupported-slug',
])
export type MeasurementDiscoveryReason = z.infer<typeof measurementDiscoveryReasonSchema>

export const measurementDiscoveryDiagnosticKindSchema = z.enum([
  'invalid-url',
  'unowned-host',
  'duplicate-url',
  'url-cap-reached',
])
export type MeasurementDiscoveryDiagnosticKind = z.infer<typeof measurementDiscoveryDiagnosticKindSchema>

export const measurementDiscoverySlugPatternSchema = z.object({
  kind: z.enum(['exact', 'prefix', 'suffix', 'contains']),
  value: z.string().trim().min(1),
}).strict()
export type MeasurementDiscoverySlugPattern = z.infer<typeof measurementDiscoverySlugPatternSchema>

export const measurementDiscoveryRouteRuleSchema = z.object({
  host: z.string().trim().min(1),
  pathTemplate: z.string().trim().min(1),
}).strict()
export type MeasurementDiscoveryRouteRule = z.infer<typeof measurementDiscoveryRouteRuleSchema>

/** Declarative input to the pure discovery kernel. It is intentionally not regex. */
export const measurementDiscoveryRuleSchema = z.object({
  primary: measurementDiscoveryRouteRuleSchema,
  aliases: z.array(measurementDiscoveryRouteRuleSchema).optional(),
  excludedSlugSuffixes: z.array(z.string().trim().min(1)).optional(),
  excludedSlugPatterns: z.array(measurementDiscoverySlugPatternSchema).optional(),
}).strict()
export type MeasurementDiscoveryRule = z.infer<typeof measurementDiscoveryRuleSchema>

/**
 * The project supplies ownership; the operator supplies only the sitemap and
 * deterministic classification rule. Without a rule the response lists the
 * sitemap's folders to choose one from. Fetching belongs to the adapter layer.
 */
export const measurementDiscoveryRequestSchema = z.object({
  sitemapUrl: z.string().url().refine(value => {
    try {
      const protocol = new URL(value).protocol
      return protocol === 'http:' || protocol === 'https:'
    } catch {
      return false
    }
  }, 'Sitemap URL must use http or https'),
  rule: measurementDiscoveryRuleSchema.optional()
    .describe('Omit to list the sitemap folders first, then use the host and pathTemplate of one as rule.primary.'),
  maxUrls: z.number().int().positive().max(10_000).optional(),
}).strict()
export type MeasurementDiscoveryRequest = z.infer<typeof measurementDiscoveryRequestSchema>

const discoveryItemSchema = z.object({
  url: z.string(),
  canonicalUrl: z.string().nullable(),
  classification: z.enum(['shared', 'unmatched', 'excluded']),
  reason: z.enum(['excluded-slug', 'shared-path', 'unmatched-path', 'alias-without-primary', 'unsupported-slug']),
}).strict().superRefine((value, ctx) => {
  const permitted: Record<typeof value.classification, readonly string[]> = {
    shared: ['shared-path'],
    unmatched: ['unmatched-path', 'alias-without-primary', 'unsupported-slug'],
    excluded: ['excluded-slug'],
  }
  if (!permitted[value.classification].includes(value.reason)) {
    ctx.addIssue({ code: 'custom', message: 'Discovery classification and reason do not match' })
  }
})

export const measurementDiscoveryCandidateSchema = z.object({
  classification: z.literal('proposed'),
  reason: z.literal('primary-match'),
  stableKey: measurementStableKeySchema,
  slug: z.string().trim().min(1),
  label: z.string().trim().min(1),
  primaryUrl: z.string().url(),
  aliasCoverageUrls: z.array(z.string().url()),
}).strict()
export type MeasurementDiscoveryCandidate = z.infer<typeof measurementDiscoveryCandidateSchema>

export const measurementDiscoveryAliasSchema = z.object({
  classification: z.literal('alias'),
  reason: z.literal('exact-slug-match'),
  slug: z.string().trim().min(1),
  url: z.string().url(),
  targetStableKey: measurementStableKeySchema,
}).strict()
export type MeasurementDiscoveryAlias = z.infer<typeof measurementDiscoveryAliasSchema>

export const measurementDiscoveryDiagnosticSchema = z.object({
  kind: measurementDiscoveryDiagnosticKindSchema,
  url: z.string(),
  canonicalUrl: z.string().nullable(),
  duplicateOf: z.string().optional(),
}).strict()
export type MeasurementDiscoveryDiagnostic = z.infer<typeof measurementDiscoveryDiagnosticSchema>

/** A sitemap folder whose `host` and `pathTemplate` can be sent back unchanged as `rule.primary`. */
export const measurementDiscoveryFolderSchema = z.object({
  host: z.string().min(1),
  pathTemplate: z.string().min(1),
  pages: z.number().int().positive().describe('How many Targets this folder proposes as rule.primary, before exclusions.'),
  exampleUrl: z.string().url(),
}).strict()
export type MeasurementDiscoveryFolder = z.infer<typeof measurementDiscoveryFolderSchema>

/** The wire response mirrors the pure classifier's folder list and five explicit outcome buckets. */
export const measurementDiscoveryResponseSchema = z.object({
  folders: z.array(measurementDiscoveryFolderSchema)
    .describe('Every sitemap folder on the project\'s domains with a page that can become a Target, largest first.'),
  proposed: z.array(measurementDiscoveryCandidateSchema),
  aliases: z.array(measurementDiscoveryAliasSchema),
  shared: z.array(discoveryItemSchema),
  unmatched: z.array(discoveryItemSchema),
  excluded: z.array(discoveryItemSchema),
  diagnostics: z.array(measurementDiscoveryDiagnosticSchema),
}).strict().superRefine((value, ctx) => {
  const buckets: Array<[string, readonly typeof value.shared[number]['classification'][]]> = [
    ['shared', ['shared']],
    ['unmatched', ['unmatched']],
    ['excluded', ['excluded']],
  ]
  for (const [name, allowed] of buckets) {
    for (const item of value[name as keyof Pick<typeof value, 'shared' | 'unmatched' | 'excluded'>]) {
      if (!allowed.includes(item.classification)) {
        ctx.addIssue({ code: 'custom', path: [name], message: 'Discovery item is in the wrong result bucket' })
      }
    }
  }
})
export type MeasurementDiscoveryResponse = z.infer<typeof measurementDiscoveryResponseSchema>

/** The exact attribution vocabulary. Unknown classes must never be coerced. */
export const measurementAttributionClassSchema = z.enum([
  'assigned',
  'sibling',
  'ownedUnmapped',
  'external',
  'ambiguous',
  'invalid',
])
export type MeasurementAttributionClass = z.infer<typeof measurementAttributionClassSchema>

export const measurementUsageEdgeTypeSchema = z.enum(['baseline', 'target'])
export type MeasurementUsageEdgeType = z.infer<typeof measurementUsageEdgeTypeSchema>

export const measurementMetricReasonSchema = z.enum([
  'incomplete',
  'evidence-incomplete',
  'identity-ambiguous',
  'no-population',
  'aliasless',
  'no-competitors',
  'no-project-aliases',
  // Every answer came from an engine that returns no sources (a local model
  // with no web access), so the citation was never measured.
  'citation-not-measured',
])
export type MeasurementMetricReason = z.infer<typeof measurementMetricReasonSchema>

/**
 * A rate is either measured or wholly unavailable. A missing answer never
 * shrinks a denominator. Three kinds of saved answer leave both sides of a rate
 * and are counted beside it instead (absent means none):
 * - `unattributed`, on a mention rate: the answer's identity could not be tied
 *   to one Property, or it was asked only for Properties without a name that
 *   counts as a mention.
 * - `unchecked`, on a citation rate: the answer's source-link capture was
 *   incomplete. A link it did capture is not counted either.
 * - `citationNotMeasured`, on a citation rate: the answer's engine returns no
 *   sources (a local model with no web access), so it is never a miss.
 * One rate reads one signal, so `unattributed` never appears beside the other two.
 */
export const measurementRateSchema = z.union([
  z.object({
    numerator: z.number().int().nonnegative(),
    denominator: z.number().int().positive(),
    rate: fraction(z.number().min(0).max(1)),
    unattributed: z.number().int().positive().optional(),
    unchecked: z.number().int().positive().optional(),
    citationNotMeasured: z.number().int().positive().optional(),
  }).strict(),
  z.object({
    numerator: z.null(),
    denominator: z.null(),
    rate: z.null(),
    reason: measurementMetricReasonSchema,
  }).strict(),
]).superRefine((value, ctx) => {
  if (value.numerator !== null && value.numerator > value.denominator) {
    ctx.addIssue({ code: 'custom', path: ['numerator'], message: 'Rate numerator cannot exceed denominator' })
  }
  if (value.numerator !== null && value.unattributed !== undefined && value.unchecked !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['unchecked'], message: 'A rate reads one signal: unattributed (mention) and unchecked (citation) cannot share it' })
  }
  if (value.numerator !== null && value.unattributed !== undefined && value.citationNotMeasured !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['citationNotMeasured'], message: 'A rate reads one signal: unattributed (mention) and citationNotMeasured (citation) cannot share it' })
  }
})
export type MeasurementRate = z.infer<typeof measurementRateSchema>

/** Frozen expected work for one run. Completion compares only against this manifest. */
const normalizedMeasurementProviderSchema = z.string().trim().min(1)
  .overwrite(value => value.toLocaleLowerCase('en'))

export const measurementExpectedSlotV1Schema = z.object({
  executionId: z.string().trim().min(1),
  queryText: z.string().trim().min(1),
  provider: normalizedMeasurementProviderSchema,
  context: locationContextSchema.nullable(),
  requestedModel: z.string().trim().min(1).optional(),
}).strict()
export type MeasurementExpectedSlotV1 = z.infer<typeof measurementExpectedSlotV1Schema>

// Execution IDs and provider names may themselves contain delimiters.
// Manifests, recorded answers and fill jobs must agree on slot identity.
export function measurementSlotKey(executionId: string, provider: string): string {
  return JSON.stringify([executionId.trim(), provider.trim().toLocaleLowerCase('en')])
}

export const measurementRunManifestV1Schema = z.object({
  schemaVersion: z.literal(1),
  expectedSlots: z.array(measurementExpectedSlotV1Schema),
}).strict().superRefine((value, ctx) => {
  const seen = new Set<string>()
  for (const [index, slot] of value.expectedSlots.entries()) {
    const identity = measurementSlotKey(slot.executionId, slot.provider)
    if (seen.has(identity)) {
      ctx.addIssue({ code: 'custom', path: ['expectedSlots', index], message: 'Duplicate expected provider slot' })
    }
    seen.add(identity)
  }
})
export type MeasurementRunManifestV1 = z.infer<typeof measurementRunManifestV1Schema>

export function parseMeasurementRunManifestV1(value: unknown): MeasurementRunManifestV1 {
  return measurementRunManifestV1Schema.parse(value)
}

export function buildMeasurementRunManifestV1(input: Omit<MeasurementRunManifestV1, 'schemaVersion'>): MeasurementRunManifestV1 {
  const expectedSlots = [...input.expectedSlots]
    .map(slot => measurementExpectedSlotV1Schema.parse(slot))
    .sort((left, right) => (
      compareText(left.executionId, right.executionId)
      || compareText(left.provider, right.provider)
      || compareText(left.queryText, right.queryText)
      || compareText(left.context?.label ?? '', right.context?.label ?? '')
      || compareText(left.requestedModel ?? '', right.requestedModel ?? '')
    ))
  return measurementRunManifestV1Schema.parse({ schemaVersion: 1, expectedSlots })
}

export const measurementCompletenessSchema = z.object({
  executed: z.number().int().nonnegative(),
  expected: z.number().int().nonnegative(),
  complete: z.boolean(),
  sourceComplete: z.boolean(),
  /**
   * How many of the executed answers had every cited URL captured. Rates that
   * depend on citations are computed over these, so a reader can always see the
   * basis a rate stands on rather than assuming it covered every answer.
   */
  sourceCompleteObservations: z.number().int().nonnegative(),
  /**
   * Executed answers whose engine returns no sources (a local model), so their
   * citation was never measured. Outside `sourceCompleteObservations` and never
   * a reason for `sourceComplete` to be false: nothing was left uncaptured.
   * Defaults to 0 for a server that predates the field.
   */
  citationNotMeasuredObservations: z.number().int().nonnegative().default(0),
  answerComplete: z.boolean(),
}).strict()
export type MeasurementCompleteness = z.infer<typeof measurementCompletenessSchema>

export const measurementSovDomainSchema = z.union([
  z.object({
    domain: z.string().trim().min(1),
    own: z.boolean(),
    presentIn: z.number().int().nonnegative(),
    of: z.number().int().positive(),
  }).strict(),
  z.object({
    domain: z.string().trim().min(1),
    own: z.boolean(),
    presentIn: z.null(),
    of: z.null(),
    reason: measurementMetricReasonSchema,
  }).strict(),
])
export type MeasurementSovDomain = z.infer<typeof measurementSovDomainSchema>

export const measurementSovSchema = z.object({
  domains: z.array(measurementSovDomainSchema),
  providers: z.array(z.object({
    provider: providerNameSchema,
    domains: z.array(measurementSovDomainSchema),
  }).strict()),
}).strict()
export type MeasurementSov = z.infer<typeof measurementSovSchema>

export const measurementProviderCoverageSchema = z.object({
  provider: providerNameSchema,
  completeness: measurementCompletenessSchema,
  answerCoverage: measurementRateSchema,
}).strict()
export type MeasurementProviderCoverage = z.infer<typeof measurementProviderCoverageSchema>

export const measurementGroupReportSchema = z.object({
  id: z.string().trim().min(1),
  label: z.string().trim().min(1),
  /** Drill-down ids only; groups never own query assignments. */
  targetIds: z.array(z.string().trim().min(1)),
  completeness: measurementCompletenessSchema,
  answerCoverage: measurementRateSchema,
  targetCoverage: measurementRateSchema,
  sov: measurementSovSchema,
  providers: z.array(measurementProviderCoverageSchema),
}).strict()
export type MeasurementGroupReport = z.infer<typeof measurementGroupReportSchema>

export const measurementTargetProviderReportSchema = z.object({
  provider: providerNameSchema,
  completeness: measurementCompletenessSchema,
  citationCoverage: measurementRateSchema,
  mentionCoverage: measurementRateSchema,
}).strict()
export type MeasurementTargetProviderReport = z.infer<typeof measurementTargetProviderReportSchema>

export const measurementTargetReportSchema = z.object({
  id: z.string().trim().min(1),
  label: z.string().trim().min(1),
  completeness: measurementCompletenessSchema,
  citationCoverage: measurementRateSchema,
  mentionCoverage: measurementRateSchema,
  providers: z.array(measurementTargetProviderReportSchema),
}).strict()
export type MeasurementTargetReport = z.infer<typeof measurementTargetReportSchema>

export const measurementAttributionEvidenceSchema = z.object({
  observationId: z.string().trim().min(1),
  expectedSlotId: z.string().trim().min(1),
  executionId: z.string().trim().min(1),
  usageEdgeId: z.string().trim().min(1),
  usageEdgeType: measurementUsageEdgeTypeSchema,
  provider: providerNameSchema,
  queryText: z.string().trim().min(1),
  location: z.string().nullable(),
  sourceUrl: z.string(),
  bridged: z.boolean(),
  historical: z.boolean(),
  evidenceComplete: z.boolean(),
  classification: measurementAttributionClassSchema,
  normalizedUrl: z.string().nullable(),
  matchedTargetIds: z.array(z.string().trim().min(1)),
  matchedUrlIds: z.array(z.string().trim().min(1)),
}).strict()
export type MeasurementAttributionEvidence = z.infer<typeof measurementAttributionEvidenceSchema>

/** One cited URL as it hangs off the answer it was cited in. */
export const measurementAnswerSourceSchema = z.object({
  sourceUrl: z.string(),
  normalizedUrl: z.string().nullable(),
  classification: measurementAttributionClassSchema,
  matchedTargetIds: z.array(z.string().trim().min(1)),
  matchedUrlIds: z.array(z.string().trim().min(1)),
}).strict()
export type MeasurementAnswerSource = z.infer<typeof measurementAnswerSourceSchema>

/**
 * One row per ANSWER a Property was measured on, rather than one row per cited
 * URL.
 *
 * The per-URL shape can only ever describe a citation: an answer that mentioned
 * the Property without linking it has no URL to hang a row on, and an answer
 * that did neither produces nothing at all. Both readings are the ones a reader
 * came to the panel for, so the row is the answer and the URLs nest inside it —
 * `sources` is empty for the answers that explain a gap.
 *
 * `mentioned` is nullable because `answerText` can be missing on a bridged or
 * legacy observation. A missing signal must never render as "not mentioned":
 * absent is not zero. `queryClass` is nullable for the same reason — a baseline
 * usage edge belongs to no Property and so carries no frozen assignment class.
 */
export const measurementAnswerEvidenceSchema = z.object({
  observationId: z.string().trim().min(1),
  expectedSlotId: z.string().trim().min(1),
  executionId: z.string().trim().min(1),
  usageEdgeId: z.string().trim().min(1),
  usageEdgeType: measurementUsageEdgeTypeSchema,
  provider: providerNameSchema,
  queryText: z.string().trim().min(1),
  location: z.string().nullable(),
  // A union rather than `.nullable()` on the shared enum: the SDK generator
  // drops nullability from a wrapped enum ref, so `.nullable()` typed this
  // non-nullable in TypeScript while the route legitimately returns null on a
  // baseline edge. A consumer got no null branch for a value it can receive.
  queryClass: z.union([z.enum(['branded', 'non-brand']), z.null()]),
  mentioned: z.boolean().nullable(),
  /**
   * `wrong-subject` when the answer writes this Property's name but sentiment
   * found it is about another subject, so `mentioned` is false. Null when no
   * sentiment verdict changes the mention, and always on a baseline edge.
   * Defaults to null for a row from a server that predates the field.
   */
  mentionIdentity: z.union([mentionIdentitySchema, z.null()]).default(null),
  /**
   * Null where citation capture was incomplete and nothing matched: with the
   * sources unseen, "not cited" is a claim the run does not support. Also null
   * when the engine returns no sources at all (`citationMeasured: false`).
   */
  cited: z.boolean().nullable(),
  /**
   * False when the answer's engine returns no sources (a local model with no
   * web access): its citation was never measured, which is not the same as
   * sources only partly saved (`evidenceComplete: false`). Defaults to true for
   * a row from a server that predates the field.
   */
  citationMeasured: z.boolean().default(true),
  sources: z.array(measurementAnswerSourceSchema),
  /** Always the FULL count, so a capped `sources` array cannot read as complete. */
  sourceCount: z.number().int().nonnegative(),
  sourcesTruncated: z.boolean(),
  bridged: z.boolean(),
  historical: z.boolean(),
  evidenceComplete: z.boolean(),
}).strict()
export type MeasurementAnswerEvidence = z.infer<typeof measurementAnswerEvidenceSchema>

/** One of this Property's own pages, cited in an answer to a query it is not assigned. */
export const measurementOtherQuerySourceSchema = z.object({
  sourceUrl: z.string(),
  normalizedUrl: z.string().nullable(),
  matchedUrlIds: z.array(z.string().trim().min(1)),
}).strict()
export type MeasurementOtherQuerySource = z.infer<typeof measurementOtherQuerySourceSchema>

/**
 * One answer to a query this Property is NOT assigned that cited one of its own
 * pages. The Property was never measured on the query, so the row is outside
 * every Mentioned and Cited rate for it, and nothing here moves one.
 *
 * The class is that of the query's assignments to `assignedTargetKeys`, the
 * Properties the query was asked for. A query assigned Branded to one Property
 * and Non-brand to another yields one row per class, so the two classes never
 * share a list.
 */
export const measurementOtherQueryCitationSchema = z.object({
  observationId: z.string().trim().min(1),
  expectedSlotId: z.string().trim().min(1),
  executionId: z.string().trim().min(1),
  provider: providerNameSchema,
  queryText: z.string().trim().min(1),
  location: z.string().nullable(),
  queryClass: z.enum(['branded', 'non-brand']),
  assignedTargetKeys: z.array(measurementV2StableKeySchema).min(1),
  /** Only this Property's pages; other links in the answer are not listed. */
  sources: z.array(measurementOtherQuerySourceSchema).min(1),
  /** Always the FULL count of this Property's cited pages in the answer. */
  sourceCount: z.number().int().positive(),
  sourcesTruncated: z.boolean(),
  /** False when the engine's source list was only partly saved. */
  evidenceComplete: z.boolean(),
}).strict()
export type MeasurementOtherQueryCitation = z.infer<typeof measurementOtherQueryCitationSchema>

export const measurementReportDiagnosticsSchema = z.object({
  bridgedObservationIds: z.array(z.string()),
  historicalObservationIds: z.array(z.string()),
  evidenceIncompleteObservationIds: z.array(z.string()),
  /** Answers whose engine returns no sources; never evidence-incomplete or historical. */
  citationNotMeasuredObservationIds: z.array(z.string()).default([]),
  ambiguousObservationIds: z.array(z.string()),
  unmatchedObservationIds: z.array(z.string()),
}).strict()
export type MeasurementReportDiagnostics = z.infer<typeof measurementReportDiagnosticsSchema>

export const measurementReportRunSchema = z.object({
  id: z.string().trim().min(1),
  status: z.enum(['completed', 'partial']),
  createdAt: z.string().datetime(),
  startedAt: z.string().datetime().nullable(),
  finishedAt: z.string().datetime().nullable(),
}).strict()
export type MeasurementReportRun = z.infer<typeof measurementReportRunSchema>

/** Adapter response: a revision-pinned kernel report with optional run metadata. */
export const measurementReportResponseSchema = z.object({
  revision: z.number().int().positive(),
  /**
   * The query class every group, Target and evidence row below is taken over:
   * non-brand unless the request named another, and `all` pools branded with
   * non-brand. Null for a schema v1 revision, which records no class. Absent on
   * servers that predate it.
   */
  queryClass: measurementQueryClassFilterSchema.nullable().optional(),
  run: measurementReportRunSchema.nullable(),
  groups: z.array(measurementGroupReportSchema),
  targets: z.array(measurementTargetReportSchema),
  evidence: z.array(measurementAttributionEvidenceSchema),
  diagnostics: measurementReportDiagnosticsSchema,
}).strict()
export type MeasurementReportResponse = z.infer<typeof measurementReportResponseSchema>

/**
 * A cursor-paged slice of one Property's evidence, in the shape the caller asked
 * for.
 *
 * Exactly one page is present. `evidence` carries the published per-URL rows —
 * the same `MeasurementAttributionEvidence` the whole-report read returns, same
 * field names, same vocabulary — narrowed to the usage edges this Property owns,
 * and is what a request that names no `shape` gets. `answers` carries one row per
 * measured answer instead, with the cited URLs nested inside it.
 *
 * The other page is ABSENT rather than empty. An empty page is a statement about
 * a measurement; this is a statement about which reading was requested, and the
 * two must not look alike. `measurement.state` says which is which when a page
 * really is empty: an unmeasured Property has no evidence, and that is not the
 * same statement as a measured Property having none.
 */
export const measurementPropertyEvidenceResponseSchema = z.object({
  property: z.object({
    targetKey: measurementV2StableKeySchema,
    label: z.string().min(1),
  }).strict(),
  queryClass: measurementQueryClassFilterSchema,
  measurement: z.object({
    state: measurementStateSchema,
    displayedRunId: z.string().min(1).optional(),
    completedAt: z.string().datetime().optional(),
  }).strict(),
  evidence: measurementCursorPageSchema(measurementAttributionEvidenceSchema).optional(),
  answers: measurementCursorPageSchema(measurementAnswerEvidenceSchema).optional(),
  /** Served for `shape=other-queries`: citations of this Property's pages outside its own queries. */
  otherQueries: measurementCursorPageSchema(measurementOtherQueryCitationSchema).optional(),
}).strict().refine(
  response => [response.evidence, response.answers, response.otherQueries].filter(page => page !== undefined).length === 1,
  { message: 'Exactly one of evidence, answers or otherQueries is present, naming the shape that was served.' },
)
export type MeasurementPropertyEvidenceResponse = z.infer<typeof measurementPropertyEvidenceResponseSchema>
