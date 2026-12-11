import crypto from 'node:crypto'
import { canonicalMeasurementPlanV2Json, measurementPlanV2Schema } from '@canonry/canonry-contracts'
import { measurementPlanVersions, runs, type DatabaseClient } from '@canonry/canonry-db'

/**
 * Stores a completed Advanced answer-visibility run under a published plan:
 * the portfolio of Canonry (canonry.ai) tracks the Property `harbor` (Harbor
 * Homes) on one non-brand query, executed as `exec-builders`.
 */
export function storeAdvancedRun(db: DatabaseClient, run: { id: string; projectId: string; now: string }): void {
  const { id, projectId, now } = run
  const plan = measurementPlanV2Schema.parse({
    schemaVersion: 2,
    identities: { projectBrand: { canonicalHost: 'canonry.ai', ownedHosts: ['canonry.ai'], names: ['Canonry'] } },
    targets: [{ stableKey: 'harbor', label: 'Harbor Homes', aliases: ['Harbor Homes'], urlMatchers: [{ kind: 'host', host: 'harborhomes.example' }], mentionNotApplicable: false, discoveryIdentity: null }],
    groups: [{ stableKey: 'coast', label: 'Coast', targetKeys: ['harbor'], competitors: [] }],
    querySnapshots: [{ queryId: 'q-builders', queryText: 'home builders on the coast', provenance: { source: 'manual', sourceId: null, capturedAt: now } }],
    assignments: [{ targetKey: 'harbor', queryId: 'q-builders', queryClass: 'non-brand', executionNodeKey: 'exec-builders' }],
    executionNodes: [{ stableKey: 'exec-builders', queryId: 'q-builders', queryText: 'home builders on the coast', context: { providers: ['openai'], models: {}, location: null }, expectedSnapshots: 1 }],
    usageEdges: [{ executionNodeKey: 'exec-builders', targetKey: 'harbor', queryId: 'q-builders' }],
    compiledChecksum: 'a'.repeat(64),
  })
  const canonicalJson = canonicalMeasurementPlanV2Json(plan)
  db.insert(measurementPlanVersions).values({
    id: `${id}-plan`, projectId, revision: 1, canonicalJson, checksum: crypto.createHash('sha256').update(canonicalJson).digest('hex'),
    schemaVersion: 2, compiledChecksum: plan.compiledChecksum, createdAt: now,
  }).run()
  db.insert(runs).values({ id, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', measurementPlanVersionId: `${id}-plan`, createdAt: now }).run()
}
