import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type {
  NormalizedQueryResult,
  ProviderAdapter,
  ProviderConfig,
  ProviderHealthcheckResult,
  RawQueryResult,
  TrackedQueryInput,
} from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, queries, projects, querySnapshots, runs, usageCounters } from '@canonry/canonry-db'
import { JobRunner } from '../src/job-runner.js'
import { ProviderRegistry } from '../src/provider-registry.js'
import { resetSharedProviderExecutionGates } from '../src/provider-execution-gate.js'
import { getCurrentUsageDay, reserveDailyQueryQuota } from '../src/usage-quota.js'

// Keep shared active-call and rolling-minute history isolated between cases.
beforeEach(() => {
  resetSharedProviderExecutionGates()
})

function createTempDb(prefix: string) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  onTestFinished(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)
  return { db, tmpDir }
}

function buildAdapter(overrides?: Partial<ProviderAdapter>): ProviderAdapter {
  return {
    name: 'gemini',
    validateConfig(_config: ProviderConfig): ProviderHealthcheckResult {
      return { ok: true, provider: 'gemini', message: 'ok' }
    },
    async healthcheck(_config: ProviderConfig): Promise<ProviderHealthcheckResult> {
      return { ok: true, provider: 'gemini', message: 'ok' }
    },
    async executeTrackedQuery(_input: TrackedQueryInput, _config: ProviderConfig): Promise<RawQueryResult> {
      return {
        provider: 'gemini',
        rawResponse: {},
        model: 'stub-model',
        groundingSources: [],
        searchQueries: [],
      }
    },
    normalizeResult(_raw: RawQueryResult): NormalizedQueryResult {
      return {
        provider: 'gemini',
        answerText: 'stub answer',
        citedDomains: [],
        groundingSources: [],
        searchQueries: [],
      }
    },
    async generateText(_prompt: string, _config: ProviderConfig): Promise<string> {
      return 'stub'
    },
    ...overrides,
  }
}

function seedRunFixture(db: ReturnType<typeof createClient>, queryCount: number) {
  const now = new Date().toISOString()
  const projectId = crypto.randomUUID()
  const runId = crypto.randomUUID()

  db.insert(projects).values({
    id: projectId,
    name: 'test-project',
    displayName: 'Test Project',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    providers: [],
    createdAt: now,
    updatedAt: now,
  }).run()

  for (let index = 0; index < queryCount; index++) {
    db.insert(queries).values({
      id: crypto.randomUUID(),
      projectId,
      query: `query-${index + 1}`,
      createdAt: now,
    }).run()
  }

  db.insert(runs).values({
    id: runId,
    projectId,
    status: 'queued',
    createdAt: now,
  }).run()

  return { now, projectId, runId }
}

test('JobRunner ignores previous-day usage when enforcing maxRequestsPerDay', async () => {
  const { db } = createTempDb('canonry-job-runner-quota-')
  const { projectId, runId, now } = seedRunFixture(db, 1)

  const previousDay = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  db.insert(usageCounters).values({
    id: crypto.randomUUID(),
    scope: `${projectId}:gemini`,
    period: previousDay,
    metric: 'queries',
    count: 1,
    updatedAt: now,
  }).run()

  const registry = new ProviderRegistry()
  registry.register(buildAdapter(), {
    provider: 'gemini',
    apiKey: 'test-key',
    quotaPolicy: {
      maxConcurrency: 1,
      maxRequestsPerMinute: 60,
      maxRequestsPerDay: 1,
    },
  })

  const runner = new JobRunner(db, registry)
  await runner.executeRun(runId, projectId)

  const run = db.select().from(runs).where(eq(runs.id, runId)).get()
  expect(run?.status).toBe('completed')
  const snapshots = db.select().from(querySnapshots).where(eq(querySnapshots.runId, runId)).all()
  expect(snapshots).toHaveLength(1)
})

test('JobRunner honors capacity reserved by another run in the shared quota bucket', async () => {
  const { db } = createTempDb('canonry-job-runner-shared-quota-')
  const { projectId, runId } = seedRunFixture(db, 1)
  const period = getCurrentUsageDay()
  expect(reserveDailyQueryQuota(db, { scope: `${projectId}:gemini`, period, count: 1, limit: 1 }).reserved).toBe(true)

  const registry = new ProviderRegistry()
  registry.register(buildAdapter(), {
    provider: 'gemini', apiKey: 'test-key',
    quotaPolicy: { maxConcurrency: 1, maxRequestsPerMinute: 60, maxRequestsPerDay: 1 },
  })
  await new JobRunner(db, registry).executeRun(runId, projectId)
  expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.status).toBe('failed')
  expect(db.select().from(querySnapshots).where(eq(querySnapshots.runId, runId)).all()).toHaveLength(0)
})

test('JobRunner honors per-provider maxConcurrency for API providers', async () => {
  const { db } = createTempDb('canonry-job-runner-concurrency-')
  const { projectId, runId } = seedRunFixture(db, 3)

  let inFlight = 0
  let maxSeen = 0

  const registry = new ProviderRegistry()
  registry.register(buildAdapter({
    async executeTrackedQuery(_input: TrackedQueryInput, _config: ProviderConfig): Promise<RawQueryResult> {
      inFlight++
      maxSeen = Math.max(maxSeen, inFlight)
      await new Promise(resolve => setTimeout(resolve, 25))
      inFlight--
      return {
        provider: 'gemini',
        rawResponse: {},
        model: 'stub-model',
        groundingSources: [],
        searchQueries: [],
      }
    },
  }), {
    provider: 'gemini',
    apiKey: 'test-key',
    quotaPolicy: {
      maxConcurrency: 2,
      maxRequestsPerMinute: 60,
      maxRequestsPerDay: 100,
    },
  })

  const runner = new JobRunner(db, registry)
  await runner.executeRun(runId, projectId)

  expect(maxSeen).toBe(2)
  const run = db.select().from(runs).where(eq(runs.id, runId)).get()
  expect(run?.status).toBe('completed')
})

test('JobRunner stops dispatching new work after a run is cancelled', async () => {
  const { db } = createTempDb('canonry-job-runner-cancel-')
  const { projectId, runId } = seedRunFixture(db, 2)

  let callCount = 0
  let releaseFirstCall: (() => void) | undefined
  const firstCallStarted = new Promise<void>((resolve) => {
    releaseFirstCall = resolve
  })
  let markFirstCallStarted: (() => void) | undefined
  const waitForFirstCall = new Promise<void>((resolve) => {
    markFirstCallStarted = resolve
  })

  const registry = new ProviderRegistry()
  registry.register(buildAdapter({
    async executeTrackedQuery(_input: TrackedQueryInput, _config: ProviderConfig): Promise<RawQueryResult> {
      callCount++
      if (callCount === 1) {
        markFirstCallStarted?.()
        await firstCallStarted
      }

      return {
        provider: 'gemini',
        rawResponse: {},
        model: 'stub-model',
        groundingSources: [],
        searchQueries: [],
      }
    },
  }), {
    provider: 'gemini',
    apiKey: 'test-key',
    quotaPolicy: {
      maxConcurrency: 1,
      maxRequestsPerMinute: 60,
      maxRequestsPerDay: 100,
    },
  })

  const runner = new JobRunner(db, registry)
  const execution = runner.executeRun(runId, projectId)

  await waitForFirstCall
  db.update(runs)
    .set({ status: 'cancelled', finishedAt: new Date().toISOString(), error: 'Cancelled by user' })
    .where(eq(runs.id, runId))
    .run()
  releaseFirstCall?.()

  await execution

  const run = db.select().from(runs).where(eq(runs.id, runId)).get()
  expect(run?.status).toBe('cancelled')
  expect(callCount).toBe(1)
  const snapshots = db.select().from(querySnapshots).where(eq(querySnapshots.runId, runId)).all()
  expect(snapshots).toHaveLength(0)
})

test('JobRunner does not insert a snapshot when cancellation lands during cited URL resolution', async () => {
  const { db } = createTempDb('canonry-job-runner-cited-url-cancel-')
  const { projectId, runId } = seedRunFixture(db, 1)
  let releaseRedirect: (() => void) | undefined
  const redirectStarted = new Promise<void>((resolve) => { releaseRedirect = resolve })
  let markRedirectStarted: (() => void) | undefined
  const waitForRedirect = new Promise<void>((resolve) => { markRedirectStarted = resolve })
  const fetchImpl = vi.fn(async () => {
    markRedirectStarted?.()
    await redirectStarted
    return new Response(null, { status: 302, headers: { location: 'https://publisher.example/final' } })
  })
  vi.stubGlobal('fetch', fetchImpl)
  onTestFinished(() => vi.unstubAllGlobals())

  const registry = new ProviderRegistry()
  registry.register(buildAdapter({
    async executeTrackedQuery(_input: TrackedQueryInput, _config: ProviderConfig): Promise<RawQueryResult> {
      return { provider: 'gemini', rawResponse: {}, model: 'stub-model', groundingSources: [{ uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/pending', title: 'Pending' }], searchQueries: [] }
    },
    normalizeResult(_raw: RawQueryResult): NormalizedQueryResult {
      return { provider: 'gemini', answerText: 'stub answer', citedDomains: [], groundingSources: [{ uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/pending', title: 'Pending' }], searchQueries: [] }
    },
  }), {
    provider: 'gemini', apiKey: 'test-key', quotaPolicy: { maxConcurrency: 1, maxRequestsPerMinute: 60, maxRequestsPerDay: 100 },
  })

  const execution = new JobRunner(db, registry).executeRun(runId, projectId)
  await waitForRedirect
  db.update(runs).set({ status: 'cancelled', finishedAt: new Date().toISOString(), error: 'Cancelled by user' }).where(eq(runs.id, runId)).run()
  releaseRedirect?.()
  await execution

  expect(fetchImpl).toHaveBeenCalledTimes(1)
  expect(db.select().from(querySnapshots).where(eq(querySnapshots.runId, runId)).all()).toHaveLength(0)
  expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.status).toBe('cancelled')
})
