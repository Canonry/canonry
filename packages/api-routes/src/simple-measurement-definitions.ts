import crypto from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import {
  canonicalSimpleMeasurementDefinitionJson,
  compileQueryClassifier,
  effectiveBrandNames,
  notFound,
  resolveProjectQualifiedAliases,
  RunKinds,
  RunStatuses,
  RunTriggers,
  simpleMeasurementCompetitorNames,
  simpleMeasurementDefinitionSchema,
  validationError,
  type SimpleMeasurementDefinition,
} from '@canonry/canonry-contracts'
import { competitors, queries, querySnapshots, runs, simpleMeasurementDefinitions, type DatabaseClient } from '@canonry/canonry-db'

/** Load frozen definitions for the selected runs. Older runs may have no saved definition. */
export function frozenSimpleDefinitions(
  db: DatabaseClient,
  projectId: string,
  runIds: readonly string[],
): Map<string, SimpleMeasurementDefinition> {
  if (runIds.length === 0) return new Map()
  return new Map(db.select().from(simpleMeasurementDefinitions)
    .where(and(
      eq(simpleMeasurementDefinitions.projectId, projectId),
      inArray(simpleMeasurementDefinitions.runId, [...runIds]),
    )).all()
    .map(row => [row.runId, row.definition] as const))
}

/**
 * Record actual dispatch inputs, not the configuration at queue time.
 * The runner supplies its resolved basket; this helper does not select queries.
 * Existing plan manifests remain authoritative for advanced runs.
 */
export function captureSimpleMeasurementDefinition(db: DatabaseClient, input: {
  projectId: string
  runId: string
  definition: SimpleMeasurementDefinition
}): SimpleMeasurementDefinition | null {
  return db.transaction((tx) => {
    const run = tx.select({
      kind: runs.kind,
      trigger: runs.trigger,
      status: runs.status,
      measurementPlanVersionId: runs.measurementPlanVersionId,
    }).from(runs).where(and(eq(runs.projectId, input.projectId), eq(runs.id, input.runId))).get()
    if (!run) throw notFound('Run', input.runId)
    if (run.kind !== RunKinds['answer-visibility'] || run.trigger === RunTriggers.probe || run.measurementPlanVersionId !== null) {
      return null
    }

    const definition = simpleMeasurementDefinitionSchema.parse(input.definition)
    const classifier = compileQueryClassifier(effectiveBrandNames(definition.identity))
    if (definition.queries.some(query => query.queryClass !== (classifier?.classify(query.queryText) ?? null))) {
      throw validationError('Query classes must match the captured identity and text.')
    }
    if (definition.identity.qualifiedAliases !== undefined) {
      const expected = resolveProjectQualifiedAliases(
        definition.identity,
        definition.identity.qualifiedAliases,
        simpleMeasurementCompetitorNames(definition.competitors),
      ).value
      const captured = definition.identity.qualifiedAliases
      if (captured.length !== expected.length || captured.some((name, index) => name !== expected[index])) {
        throw validationError('Qualified aliases must be a sorted subset of the captured aliases.')
      }
    }
    const existing = tx.select().from(simpleMeasurementDefinitions)
      .where(and(eq(simpleMeasurementDefinitions.projectId, input.projectId), eq(simpleMeasurementDefinitions.runId, input.runId))).get()
    if (existing) {
      const frozen = simpleMeasurementDefinitionSchema.parse(existing.definition)
      // A later invocation must keep the original timestamp, but cannot change
      // any execution input or reinterpret its captured classification.
      // Qualified aliases are the one exception: they only change what the
      // sentiment evaluator is told, never provider execution, so a retry keeps
      // the first capture's list (or its absence) instead of failing the run.
      const { qualifiedAliases: _liveQualifiedAliases, ...liveIdentity } = definition.identity
      const replayDefinition = {
        ...definition,
        capturedAt: frozen.capturedAt,
        identity: {
          ...liveIdentity,
          ...(frozen.identity.qualifiedAliases?.length ? { qualifiedAliases: frozen.identity.qualifiedAliases } : {}),
        },
      }
      const replayChecksum = crypto.createHash('sha256').update(canonicalSimpleMeasurementDefinitionJson(replayDefinition)).digest('hex')
      if (existing.checksum !== replayChecksum) {
        // The competitor capture field was introduced after early sidecars
        // existed. A retry of such a run now supplies the current empty/live
        // competitor list, but must retain the old sidecar exactly as-is: an
        // omitted list means unavailable historical competitor identities, not
        // an inferred empty frozen set. Only this additive-field delta is safe.
        if (frozen.competitors === undefined) {
          const { competitors: _currentCompetitors, ...legacyReplayDefinition } = replayDefinition
          const legacyReplayChecksum = crypto.createHash('sha256')
            .update(canonicalSimpleMeasurementDefinitionJson(legacyReplayDefinition)).digest('hex')
          if (existing.checksum === legacyReplayChecksum) return frozen
        }
        throw validationError('This run already has a captured measurement definition. Start a new run for changed inputs.')
      }
      return frozen
    }
    if (run.status !== RunStatuses.running) {
      throw validationError('Only a running run can capture a new measurement definition.')
    }
    if (tx.select({ id: querySnapshots.id }).from(querySnapshots)
      .where(eq(querySnapshots.runId, input.runId)).limit(1).get()) {
      throw validationError('This run already has stored answers. Its measurement definition cannot be inferred afterward.')
    }

    const projectQueryIds = new Set(tx.select({ id: queries.id }).from(queries)
      .where(eq(queries.projectId, input.projectId)).all().map(query => query.id))
    if (definition.queries.some(query => !projectQueryIds.has(query.queryId))) {
      throw validationError('Every captured query must belong to the run project.')
    }
    if (definition.competitors !== undefined) {
      const liveCompetitorDomains = new Set(tx.select({ domain: competitors.domain }).from(competitors)
        .where(eq(competitors.projectId, input.projectId)).orderBy(competitors.domain).all()
        .map(competitor => competitor.domain))
      const capturedDomains = new Set(definition.competitors.map(competitor => competitor.domain))
      if (liveCompetitorDomains.size !== capturedDomains.size
        || [...liveCompetitorDomains].some(domain => !capturedDomains.has(domain))) {
        throw validationError('Captured competitors must exactly match the project competitors dispatched for this run.')
      }
    }

    const checksum = crypto.createHash('sha256')
      .update(canonicalSimpleMeasurementDefinitionJson(definition)).digest('hex')
    tx.insert(simpleMeasurementDefinitions).values({
      projectId: input.projectId,
      runId: input.runId,
      definition,
      checksum,
      capturedAt: definition.capturedAt,
    }).run()
    return definition
  })
}
