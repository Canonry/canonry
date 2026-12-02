import crypto from 'node:crypto'
import { afterEach, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { buildMeasurementRunManifestV1, canonicalMeasurementPlanJson, compileMeasurementPlan, RunStatuses } from '@canonry/canonry-contracts'
import { buildMeasurementRunManifest } from '@canonry/canonry-api-routes'
import { createClient, measurementPlans, measurementPlanVersions, migrate, projects, queries, querySnapshots, runs } from '@canonry/canonry-db'
import { ANSWER_SERVICES, createAnswerServiceAdapter } from '@canonry/canonry-provider-answer-services'
import { ProviderRegistry } from '../src/provider-registry.js'
import { JobRunner } from '../src/job-runner.js'
import { resetSharedProviderExecutionGates } from '../src/provider-execution-gate.js'

const ROUTE = 'cloro:meta-ai'
const cloro = ANSWER_SERVICES.find(service => service.descriptor.id === 'cloro')!

/** What cloro sends when Meta AI gives no answer, and also when Meta AI is down. */
function meta500(): Response {
  return new Response(JSON.stringify({ success: false, error: { code: 'INTERNAL_SERVER_ERROR', message: 'Maximum retries exceeded', timestamp: '2026-12-02T10:00:00Z' } }), { status: 500 })
}

function metaAnswer(): Response {
  return new Response(JSON.stringify({ success: true, result: { text: 'Northstar sells widgets.', sources: [], citationPills: [] } }), {
    status: 200, headers: { 'X-Credits-Charged': '5' },
  })
}

/** Runs one sweep of `cloro:meta-ai` over `queryCount` queries; `respond` answers each call by its number, from 1. */
async function sweep(kind: 'Simple' | 'Advanced', queryCount: number, respond: (call: number) => Response) {
  let calls = 0
  const fetchImpl = (async () => respond(++calls)) as typeof fetch
  const db = createClient(':memory:'); migrate(db)
  try {
    const projectId = crypto.randomUUID(); const runId = crypto.randomUUID(); const now = new Date().toISOString()
    const providers = [ROUTE]
    db.insert(projects).values({ id: projectId, name: 'northstar', displayName: 'Northstar', aliases: ['Northstar'], canonicalDomain: 'example.com',
      country: 'US', language: 'en', providers, createdAt: now, updatedAt: now }).run()
    const tracked = Array.from({ length: queryCount }, (_, index) => ({ id: `q-${index + 1}`, projectId, query: `best widgets ${index + 1}`, createdAt: now }))
    for (const query of tracked) db.insert(queries).values(query).run()
    if (kind === 'Advanced') {
      const plan = compileMeasurementPlan({ schemaVersion: 1,
        targets: [{ stableKey: 'widgets', label: 'Widgets', aliases: ['Widgets'], urls: [{ kind: 'prefix', host: 'example.com', pathPrefix: '/widgets', pathCase: 'insensitive' }] }],
        groups: [{ stableKey: 'all', label: 'All', targetKeys: ['widgets'] }], targetQuerySelections: [{ targetKey: 'widgets', queryIds: tracked.map(query => query.id) }],
      }, { canonicalDomain: 'example.com', ownedDomains: [], brandNames: ['Northstar'], defaultContext: null, locations: [], trackedQueries: tracked.map(({ id, query }) => ({ id, query })), expectedSnapshots: providers.length })
      const canonicalJson = canonicalMeasurementPlanJson(plan); const versionId = crypto.randomUUID()
      db.insert(measurementPlanVersions).values({ id: versionId, projectId, revision: 1, canonicalJson, checksum: crypto.createHash('sha256').update(canonicalJson).digest('hex'), createdAt: now }).run()
      db.insert(measurementPlans).values({ projectId, activeVersionId: versionId, createdAt: now, updatedAt: now }).run()
      db.insert(runs).values({ id: runId, projectId, status: 'queued', measurementPlanVersionId: versionId,
        measurementManifest: buildMeasurementRunManifestV1({ expectedSlots: buildMeasurementRunManifest(plan, providers).expectedSlots }), createdAt: now }).run()
    } else db.insert(runs).values({ id: runId, projectId, status: 'queued', createdAt: now }).run()
    const registry = new ProviderRegistry()
    registry.register(createAnswerServiceAdapter(cloro, { fetchImpl, sleep: async () => undefined }), {
      provider: 'cloro', apiKey: 'cloro-test-key', quotaPolicy: { maxConcurrency: 1, maxRequestsPerMinute: 1000, maxRequestsPerDay: 100 },
    })
    await new JobRunner(db, registry).executeRun(runId, projectId)
    return {
      calls,
      run: db.select().from(runs).where(eq(runs.id, runId)).get()!,
      snapshots: db.select().from(querySnapshots).where(eq(querySnapshots.runId, runId)).all(),
    }
  } finally { db.$client.close() }
}

afterEach(() => resetSharedProviderExecutionGates())

test.each(['Simple', 'Advanced'] as const)('%s sweeps keep calling Meta AI after two ambiguous 500s, and the third query is answered', async kind => {
  const outcome = await sweep(kind, 3, call => call <= 2 ? meta500() : metaAnswer())
  expect(outcome.calls).toBe(3)
  expect(outcome.snapshots.map(row => row.provider)).toEqual([ROUTE])
  // The two queries stay unmeasured; the run keeps cloro's status and code for diagnosis.
  expect(outcome.run.status).toBe(RunStatuses.partial)
  expect(outcome.run.providerFailures).toEqual({
    [ROUTE]: { message: 'cloro request failed (HTTP 500): Maximum retries exceeded (INTERNAL_SERVER_ERROR)', failedQueries: 2, stopped: false },
  })
})

test.each(['Simple', 'Advanced'] as const)('%s sweeps stop calling Meta AI after 5 ambiguous 500s in a row', async kind => {
  const outcome = await sweep(kind, 8, () => meta500())
  expect(outcome.calls).toBe(5)
  expect(outcome.snapshots).toEqual([])
  expect(outcome.run.providerFailures).toEqual({
    [ROUTE]: { message: 'cloro request failed (HTTP 500): Maximum retries exceeded (INTERNAL_SERVER_ERROR)', failedQueries: 5, stopped: true },
  })
})

test.each(['Simple', 'Advanced'] as const)('%s sweeps still stop Meta AI after two plain failures in a row', async kind => {
  const outcome = await sweep(kind, 4, () => new Response(JSON.stringify({ success: false, error: { code: 'INSUFFICIENT_CREDITS', message: 'Insufficient credits' } }), { status: 403 }))
  expect(outcome.calls).toBe(2)
  expect(outcome.run.providerFailures?.[ROUTE]).toMatchObject({ failedQueries: 2, stopped: true })
})
