import { z } from 'zod'
import { locationContextSchema, providerNameSchema } from './provider.js'

// Run and query readers need these fields without loading the plan compiler,
// URL validation, or the public suffix list that plan authoring requires.

/** Stable keys are safe to expose in URLs and API scope identifiers. */
export const measurementStableKeySchema = z.string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9][\w.~-]*$/i, 'Must be a URL-safe stable key')

export const measurementV2StableKeySchema = measurementStableKeySchema
export const measurementV2QueryIdSchema = z.string().trim().min(1).max(256)

/**
 * Measuring one slice of a published plan.
 *
 * A full sweep measures every execution node the revision froze, and its
 * expected work is the run manifest in `measurement-service.ts`. A scoped run
 * is a spot check: the operator names groups and/or targets, and only the
 * execution nodes those targets selected are measured. Resolution happens once,
 * at queue time, against the revision the run pins — never against whatever
 * plan is active when the run is later read.
 */

/**
 * What a run measured WITH, as opposed to what it measured.
 *
 * A plan revision freezes the questions, the contexts and how many snapshots
 * each question expects. It deliberately does not freeze which engines answer
 * them or which models those engines are pointed at, because a same-count swap
 * changes neither the questions nor the shape of the expected work — there is
 * nothing for a republish to change, so refusing such a run would leave the
 * operator unable to comply.
 *
 * So engine and model identity is recorded per run instead. A comparable
 * series is one plan revision measured under one execution identity; a change
 * of engine or model starts a new series under the same revision, and charts
 * break and annotate at that boundary exactly as they do at a revision
 * boundary. Nothing is refused and nothing drifts silently.
 */
export const measurementExecutionIdentitySchema = z.object({
  schemaVersion: z.literal(1),
  /** Frozen execution-language provenance; absent on legacy runs. Separate from the engine/model checksum. */
  language: z.string().min(1).optional(),
  /** Sorted, lower-cased provider names. */
  providers: z.array(z.string().min(1)).min(1),
  /** Provider → the model that will actually answer, however it was resolved. */
  models: z.record(z.string().min(1), z.string().min(1)),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()
export type MeasurementExecutionIdentity = z.output<typeof measurementExecutionIdentitySchema>

/** Caller-supplied scope on a run trigger. Both lists are optional; omitting both means a full sweep. */
export const measurementRunScopeRequestSchema = z.object({
  groups: z.array(measurementStableKeySchema).optional(),
  targets: z.array(measurementStableKeySchema).optional(),
}).strict()
export type MeasurementRunScopeRequest = z.output<typeof measurementRunScopeRequestSchema>

/**
 * The scope as resolved against the pinned revision, recorded on the run.
 * `groups` and `targets` are what the caller asked for; `resolvedTargets` is
 * the expansion actually measured, so a reader can tell a spot check from a
 * full sweep without re-deriving group membership from a plan that has since
 * moved on.
 */
export const measurementRunScopeSchema = z.object({
  groups: z.array(measurementStableKeySchema),
  targets: z.array(measurementStableKeySchema),
  /** Question texts, when the slice was chosen by question rather than by target. */
  queries: z.array(z.string().min(1)),
  resolvedTargets: z.array(measurementStableKeySchema),
}).strict().superRefine((value, ctx) => {
  if (value.resolvedTargets.length === 0 && value.queries.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['resolvedTargets'], message: 'A recorded scope must name something it measured' })
  }
})
export type MeasurementRunScope = z.output<typeof measurementRunScopeSchema>

/** The dedup identity: one provider request per unique query + context + provider slot. */
export const measurementV2ExecutionContextSchema = z.object({
  providers: z.array(providerNameSchema).min(1),
  models: z.record(providerNameSchema, z.string().min(1)),
  location: locationContextSchema.nullable(),
}).strict()
export type MeasurementV2ExecutionContext = z.output<typeof measurementV2ExecutionContextSchema>

/** Target reuse of one execution node adds an edge, never a second provider call. */
export const measurementV2UsageEdgeSchema = z.object({
  executionNodeKey: z.string().min(1),
  targetKey: measurementV2StableKeySchema,
  queryId: measurementV2QueryIdSchema,
}).strict()
export type MeasurementV2UsageEdge = z.output<typeof measurementV2UsageEdgeSchema>
