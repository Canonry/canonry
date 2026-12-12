import crypto from 'node:crypto'
import { afterEach, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { buildMeasurementRunManifestV1, canonicalMeasurementPlanJson, compileMeasurementPlan, parseRunError, RUN_FILL_PROVIDER_BREAKER, RunStatuses } from '@canonry/canonry-contracts'
import { buildMeasurementRunManifest, queueRunFill } from '@canonry/canonry-api-routes'
import { createClient, measurementPlans, measurementPlanVersions, migrate, projects, queries, querySnapshots, runs } from '@canonry/canonry-db'
import { ANSWER_SERVICES, createAnswerServiceAdapter } from '@canonry/canonry-provider-answer-services'
import { ProviderRegistry } from '../src/provider-registry.js'
import { JobRunner } from '../src/job-runner.js'
import { resetSharedProviderExecutionGates } from '../src/provider-execution-gate.js'

const ROUTE = 'cloro:meta-ai'
const cloro = ANSWER_SERVICES.find(service => service.descriptor.id === 'cloro')!

/** cloro's documented answer when Meta AI blocks a prompt: no credits charged, and every retry is refused too. */
function refused(): Response {
  return new Response(JSON.stringify({ success: false, error: {
    code: 'PROMPT_REFUSED', message: 'Meta AI blocks this prompt for logged-out users. Retrying will not help. No credits were charged.',
    details: { errorType: 'metaAiPromptBlocked' }, timestamp: '2026-12-07T10:00:00Z',
  } }), { status: 422 })
}

function meta500(): Response {
  return new Response(JSON.stringify({ success: false, error: { code: 'INTERNAL_SERVER_ERROR', message: 'Maximum retries exceeded', timestamp: '2026-12-07T10:00:00Z' } }), { status: 500 })
}

/** An answer whose search found pages but cites none. */
function metaAnswer(): Response {
  return new Response(JSON.stringify({ success: true, result: {
    text: 'Northstar sells widgets.', sources: [], citationPills: [],
    searchQueries: ['Searching widget makers'], searchedPages: [{ position: 1, label: 'Widget makers', url: 'https://widgets.example/makers' }],
  } }), { status: 200, headers: { 'X-Credits-Charged': '5' } })
}

/** A project that tracks `queryCount` queries on `cloro:meta-ai`, with a queued run. */
function seed(db: ReturnType<typeof createClient>, kind: 'Simple' | 'Advanced', queryCount: number) {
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
      // The route's model is frozen on each slot, as a fill requires.
      measurementManifest: buildMeasurementRunManifestV1({ expectedSlots: buildMeasurementRunManifest(plan, providers).expectedSlots.map(slot => ({ ...slot, requestedModel: 'meta-ai' })) }),
      createdAt: now }).run()
  } else db.insert(runs).values({ id: runId, projectId, status: 'queued', createdAt: now }).run()
  return { projectId, runId }
}

/** A runner whose cloro calls get `respond(call)`, counting calls from 1. */
function runner(db: ReturnType<typeof createClient>, respond: (call: number) => Response) {
  const counter = { calls: 0 }
  const fetchImpl = (async () => respond(++counter.calls)) as typeof fetch
  const registry = new ProviderRegistry()
  registry.register(createAnswerServiceAdapter(cloro, { fetchImpl, sleep: async () => undefined }), {
    provider: 'cloro', apiKey: 'cloro-test-key', quotaPolicy: { maxConcurrency: 1, maxRequestsPerMinute: 1000, maxRequestsPerDay: 100 },
  })
  return { counter, jobs: new JobRunner(db, registry) }
}

function outcome(db: ReturnType<typeof createClient>, runId: string) {
  return {
    run: db.select().from(runs).where(eq(runs.id, runId)).get()!,
    snapshots: db.select().from(querySnapshots).where(eq(querySnapshots.runId, runId)).all(),
  }
}

/** Runs one sweep of `cloro:meta-ai` over `queryCount` queries. */
async function sweep(kind: 'Simple' | 'Advanced', queryCount: number, respond: (call: number) => Response) {
  const db = createClient(':memory:'); migrate(db)
  try {
    const { projectId, runId } = seed(db, kind, queryCount)
    const { counter, jobs } = runner(db, respond)
    await jobs.executeRun(runId, projectId)
    return { calls: counter.calls, ...outcome(db, runId) }
  } finally { db.$client.close() }
}

afterEach(() => resetSharedProviderExecutionGates())

test.each(['Simple', 'Advanced'] as const)('%s sweeps leave two refused queries unmeasured and answer the third', async kind => {
  const result = await sweep(kind, 3, call => call <= 2 ? refused() : metaAnswer())
  expect(result.calls).toBe(3)
  // Search ran and cited nothing: retrieval is used, with no cited domain.
  expect(result.snapshots.map(row => [row.provider, row.retrievalStatus, row.citedDomains])).toEqual([[ROUTE, 'used', []]])
  // The run is partial and says why, but a refusal is not a provider failure.
  expect(result.run.status).toBe(RunStatuses.partial)
  expect(result.run.providerFailures ?? null).toBeNull()
  expect(parseRunError(result.run.error)?.providers?.[ROUTE]?.message).toBe(
    'cloro request failed (HTTP 422): Meta AI blocks this prompt for logged-out users. Retrying will not help. No credits were charged. (PROMPT_REFUSED)',
  )
})

test.each(['Simple', 'Advanced'] as const)('%s sweeps call Meta AI for every query, however many it refuses', async kind => {
  const result = await sweep(kind, 6, () => refused())
  expect(result.calls).toBe(6)
  expect(result.snapshots).toEqual([])
  expect(result.run.providerFailures ?? null).toBeNull()
})

test.each(['Simple', 'Advanced'] as const)('%s sweeps stop Meta AI after two 500s in a row, as for any provider failure', async kind => {
  const result = await sweep(kind, 4, () => meta500())
  expect(result.calls).toBe(2)
  expect(result.run.providerFailures).toEqual({
    [ROUTE]: { message: 'cloro request failed (HTTP 500): Maximum retries exceeded (INTERNAL_SERVER_ERROR)', failedQueries: 2, stopped: true },
  })
})

test('an Advanced fill does not count refused queries toward its breaker, and tries every missing slot', async () => {
  const db = createClient(':memory:'); migrate(db)
  try {
    const { projectId, runId } = seed(db, 'Advanced', 5)
    // The sweep answers the first query and leaves four refused.
    await runner(db, call => call === 1 ? metaAnswer() : refused()).jobs.executeRun(runId, projectId)
    expect(outcome(db, runId).run.status).toBe(RunStatuses.partial)

    const admitted = queueRunFill(db, runId)
    if (admitted.kind !== 'queued') throw new Error(`expected queued, got ${admitted.kind}`)
    // More refusals than the fill's breaker allows failures in a row, then an answer.
    const fill = runner(db, call => call <= RUN_FILL_PROVIDER_BREAKER ? refused() : metaAnswer())
    await fill.jobs.executeRunFill(admitted.fill.id)
    expect(fill.counter.calls).toBe(4)
    expect(outcome(db, runId).snapshots).toHaveLength(2)
  } finally { db.$client.close() }
})
