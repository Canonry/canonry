import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { test, expect, onTestFinished, beforeEach, vi } from 'vitest'
import { queueRunIfProjectIdle } from '@canonry/canonry-api-routes'
import { RunStatuses } from '@canonry/canonry-contracts'
import type {
  NormalizedQueryResult,
  ProviderAdapter,
  ProviderConfig,
  ProviderHealthcheckResult,
  RawQueryResult,
  TrackedQueryInput,
} from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, projects, queries, runs } from '@canonry/canonry-db'
import { JobRunner } from '../src/job-runner.js'
import { ProviderRegistry } from '../src/provider-registry.js'
import { getSharedProviderExecutionGate, resetSharedProviderExecutionGates, updateSharedProviderExecutionGate } from '../src/provider-execution-gate.js'
import { quotaUsed, runRow, seedPlannedProject, snapshotRows } from './provider-batch-harness.js'

/**
 * NEW-3: `ProviderExecutionGate` holds the per-provider concurrency and
 * rate-limit budget for one upstream API key. Two runs for two DIFFERENT
 * projects can be in flight at once (the scheduler does not serialize
 * projects against each other), and both name the same provider — they share
 * the same upstream key and the same real-world rate limit. A gate built
 * fresh per run gives each run its own independent budget against that same
 * key, silently multiplying the configured limit by the number of concurrent
 * runs. The gate must be shared process-wide, one per provider name.
 */

beforeEach(() => {
  resetSharedProviderExecutionGates()
})

function buildAdapter(onDispatch: () => Promise<void> | void): ProviderAdapter {
  return {
    name: 'gemini',
    validateConfig(_config: ProviderConfig): ProviderHealthcheckResult {
      return { ok: true, provider: 'gemini', message: 'ok' }
    },
    async healthcheck(_config: ProviderConfig): Promise<ProviderHealthcheckResult> {
      return { ok: true, provider: 'gemini', message: 'ok' }
    },
    async executeTrackedQuery(_input: TrackedQueryInput, _config: ProviderConfig): Promise<RawQueryResult> {
      await onDispatch()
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
  }
}

function seedProjectAndRun(db: ReturnType<typeof createClient>, queryCount: number) {
  const now = new Date().toISOString()
  const projectId = crypto.randomUUID()
  const runId = crypto.randomUUID()

  db.insert(projects).values({
    id: projectId,
    name: `project-${projectId}`,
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

  return { projectId, runId }
}

test('two concurrent runs for different projects share one concurrency budget for the same provider', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-shared-gate-'))
  onTestFinished(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)
  onTestFinished(() => { db.$client.close() })

  let inFlight = 0
  let maxSeen = 0
  const adapter = buildAdapter(async () => {
    inFlight++
    maxSeen = Math.max(maxSeen, inFlight)
    await new Promise(resolve => setTimeout(resolve, 30))
    inFlight--
  })

  const registry = new ProviderRegistry()
  registry.register(adapter, {
    provider: 'gemini',
    apiKey: 'test-key',
    // A budget of 1 in-flight request against this provider. If each run
    // gets its own gate, two runs dispatching at once will still peak at 2 —
    // the whole point of a SHARED gate is that the peak stays at 1 no matter
    // how many runs are in flight for it concurrently.
    quotaPolicy: { maxConcurrency: 1, maxRequestsPerMinute: 60, maxRequestsPerDay: 100 },
  })

  const runnerA = new JobRunner(db, registry)
  const runnerB = new JobRunner(db, registry)
  const { projectId: projectA, runId: runIdA } = seedProjectAndRun(db, 2)
  const { projectId: projectB, runId: runIdB } = seedProjectAndRun(db, 2)

  await Promise.all([
    runnerA.executeRun(runIdA, projectA),
    runnerB.executeRun(runIdB, projectB),
  ])

  expect(maxSeen).toBe(1)
})

function registerQuota(registry: ProviderRegistry, maxConcurrency: number, maxRequestsPerMinute: number): void {
  registry.register(buildAdapter(() => {}), {
    provider: 'gemini', apiKey: 'test-key',
    quotaPolicy: { maxConcurrency, maxRequestsPerMinute, maxRequestsPerDay: 100 },
  })
}

function seedSweep(db: ReturnType<typeof createClient>, kind: 'Simple' | 'Advanced', count: number) {
  if (kind === 'Simple') return seedProjectAndRun(db, count)
  const { projectId } = seedPlannedProject({ db, count, schema: 2, providers: ['gemini'] })
  const queued = queueRunIfProjectIdle(db, { projectId, runnableProviders: ['gemini'] })
  if (queued.conflict || queued.refused) throw new Error('expected a runnable sweep')
  return { projectId, runId: queued.runId }
}

test.each(['Simple', 'Advanced'] as const)('%s sweeps share newly available capacity with a waiting project', async kind => {
  const db = createTestDatabase()
  onTestFinished(() => { db.$client.close() })
  const large = seedSweep(db, kind, 16)
  const peer = seedProjectAndRun(db, 1)
  const registry = new ProviderRegistry()
  const runner = new JobRunner(db, registry)
  const hold = Promise.withResolvers<void>()
  const started: string[] = []
  const register = (label: string, maxConcurrency: number) => {
    registry.register(buildAdapter(() => {
      started.push(label)
      return hold.promise
    }), {
      provider: 'gemini', apiKey: 'test-key',
      quotaPolicy: { maxConcurrency, maxRequestsPerMinute: 60, maxRequestsPerDay: 100 },
    })
  }
  register('large', 1)
  const first = runner.executeRun(large.runId, large.projectId)
  register('peer', 1)
  const second = runner.executeRun(peer.runId, peer.projectId)
  register('reloaded', 3)
  await new Promise(resolve => setImmediate(resolve))
  const beforeRelease = [...started]
  hold.resolve()
  await Promise.all([first, second])

  // The peer should not wait behind the entire first basket. Both sweeps
  // still use their original registrations even after a live quota change.
  expect(beforeRelease.sort()).toEqual(['large', 'large', 'peer'])
  expect(started.filter(label => label === 'large')).toHaveLength(16)
  expect(new Set(snapshotRows(db, large.runId).map(row => row.queryText)).size).toBe(16)
  expect(snapshotRows(db, peer.runId)).toHaveLength(1)
  expect(quotaUsed(db, large.projectId, 'gemini')).toBe(16)
  expect(quotaUsed(db, peer.projectId, 'gemini')).toBe(1)
})

test.each(['cancel', 'breaker'] as const)('%s frees an API sweep waiting for the minute window without charging its remaining queries', async stop => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  onTestFinished(() => vi.useRealTimers())
  const db = createTestDatabase()
  onTestFinished(() => { db.$client.close() })
  const sweep = seedSweep(db, stop === 'cancel' ? 'Simple' : 'Advanced', 8)
  const peer = seedProjectAndRun(db, 1)
  const registry = new ProviderRegistry()
  const runner = new JobRunner(db, registry)
  const quotaPolicy = { maxConcurrency: 1, maxRequestsPerMinute: 2, maxRequestsPerDay: 100 }
  let calls = 0
  registry.register(buildAdapter(() => {
    calls++
    if (stop === 'breaker') throw new Error('Insufficient provider credits')
  }), { provider: 'gemini', apiKey: 'test-key', quotaPolicy })
  const first = runner.executeRun(sweep.runId, sweep.projectId)
  await vi.advanceTimersByTimeAsync(0)
  if (stop === 'cancel') {
    db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: new Date().toISOString() }).where(eq(runs.id, sweep.runId)).run()
    await runner.cancelRunBatches(sweep.runId, sweep.projectId)
    await vi.advanceTimersByTimeAsync(0)
  }
  const chargedAtStop = quotaUsed(db, sweep.projectId, 'gemini')
  // One extra token should go to the peer, even before the window rolls.
  registerQuota(registry, 1, 3)
  const second = runner.executeRun(peer.runId, peer.projectId)
  await vi.advanceTimersByTimeAsync(59_999)
  const peerStatus = runRow(db, peer.runId).status
  await vi.runAllTimersAsync()
  await Promise.all([first, second])

  expect(chargedAtStop).toBe(2)
  expect(calls).toBe(2)
  expect(peerStatus).toBe(RunStatuses.completed)
  expect(quotaUsed(db, peer.projectId, 'gemini')).toBe(1)
  expect(runRow(db, sweep.runId).status).toBe(stop === 'cancel' ? RunStatuses.cancelled : RunStatuses.failed)
  expect(snapshotRows(db, sweep.runId)).toHaveLength(stop === 'cancel' ? 2 : 0)
})

test('one ChatGPT tab stays exclusive across quota updates and canceled requests never spend a dispatch', async () => {
  const gate = getSharedProviderExecutionGate('cdp:chatgpt', 3, 2)
  const hold = Promise.withResolvers<void>()
  const first = gate.run(() => hold.promise)
  const cancel = new AbortController()
  const admitted: string[] = []
  const sent: string[] = []
  const submit = (name: string, signal?: AbortSignal) => gate.run(async () => {
    sent.push(name)
  }, signal, () => { admitted.push(name) })
  const canceled = submit('canceled', cancel.signal)
  const next = submit('next')
  updateSharedProviderExecutionGate('CDP:ChatGPT', 4, 2)
  cancel.abort()
  hold.resolve()
  await expect(canceled).rejects.toMatchObject({ name: 'AbortError' })
  await Promise.all([first, next])
  expect(admitted).toEqual(['next'])
  expect(sent).toEqual(['next'])
})

test('lowering a registered concurrency cap waits for existing calls to drain before dispatching queued work', async () => {
  vi.useFakeTimers()
  onTestFinished(() => vi.useRealTimers())
  const registry = new ProviderRegistry()
  registerQuota(registry, 3, 60)
  const gate = getSharedProviderExecutionGate('gemini', 3, 60)
  const started: number[] = []
  const releases = new Map<number, () => void>()
  const executions = [0, 1, 2, 3].map(id => gate.run(async () => {
    started.push(id)
    await new Promise<void>(resolve => releases.set(id, resolve))
  }))
  await vi.advanceTimersByTimeAsync(0)
  const beforeChange = [...started]
  registerQuota(registry, 1, 60)
  releases.get(0)?.()
  await vi.advanceTimersByTimeAsync(0)
  const afterFirstRelease = [...started]
  releases.get(1)?.()
  await vi.advanceTimersByTimeAsync(0)
  const afterSecondRelease = [...started]
  releases.get(2)?.()
  await vi.advanceTimersByTimeAsync(0)
  const afterDrain = [...started]
  releases.get(3)?.()
  await Promise.all(executions)

  expect(beforeChange).toEqual([0, 1, 2])
  expect(afterFirstRelease).toEqual([0, 1, 2])
  expect(afterSecondRelease).toEqual([0, 1, 2])
  expect(afterDrain).toEqual([0, 1, 2, 3])
})

test('raising concurrency wakes queued work without resetting the minute budget or restoring an older run policy', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  onTestFinished(() => vi.useRealTimers())
  const registry = new ProviderRegistry()
  registerQuota(registry, 1, 2)
  const gate = getSharedProviderExecutionGate('gemini', 1, 2)
  const started: number[] = []
  const releases = new Map<number, () => void>()
  const hold = (id: number) => async () => {
    started.push(id)
    await new Promise<void>(resolve => releases.set(id, resolve))
  }
  const executions = [gate.run(hold(0)), gate.run(hold(1)), gate.run(hold(2))]
  await vi.advanceTimersByTimeAsync(0)
  registerQuota(registry, 3, 2)
  executions.push(getSharedProviderExecutionGate('gemini', 1, 2).run(hold(3)))
  await vi.advanceTimersByTimeAsync(0)
  const afterChange = [...started]
  releases.get(0)?.()
  releases.get(1)?.()
  await vi.advanceTimersByTimeAsync(59_999)
  const beforeWindowExpires = [...started]
  await vi.advanceTimersByTimeAsync(52)
  const afterWindowExpires = [...started]
  for (let id = 0; id < 4; id++) {
    releases.get(id)?.()
    await vi.runAllTimersAsync()
  }
  await Promise.all(executions)

  expect(afterChange).toEqual([0, 1])
  expect(beforeWindowExpires).toEqual([0, 1])
  expect(afterWindowExpires).toEqual([0, 1, 2, 3])
})

test('lowering the minute cap preserves dispatch history and waits until the new budget has capacity', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  onTestFinished(() => vi.useRealTimers())
  const registry = new ProviderRegistry()
  registerQuota(registry, 2, 3)
  const gate = getSharedProviderExecutionGate('gemini', 2, 3)
  const dispatches: number[] = []
  const dispatch = async () => { dispatches.push(Date.now()) }
  await gate.run(dispatch)
  await vi.advanceTimersByTimeAsync(1_000)
  await gate.run(dispatch)
  registerQuota(registry, 2, 1)
  const queued = gate.run(dispatch)
  await vi.advanceTimersByTimeAsync(59_051)
  const afterOldestExpires = [...dispatches]
  await vi.advanceTimersByTimeAsync(1_000)
  await queued

  expect(afterOldestExpires).toEqual([0, 1_000])
  expect(dispatches).toEqual([0, 1_000, 61_050])
})

test('raising the minute cap releases an existing rate waiter immediately', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  onTestFinished(() => vi.useRealTimers())
  const registry = new ProviderRegistry()
  registerQuota(registry, 1, 1)
  const gate = getSharedProviderExecutionGate('gemini', 1, 1)
  const dispatches: number[] = []
  const dispatch = async () => { dispatches.push(Date.now()) }
  await gate.run(dispatch)
  const queued = gate.run(dispatch)
  await vi.advanceTimersByTimeAsync(1_000)
  registerQuota(registry, 1, 2)
  await vi.advanceTimersByTimeAsync(0)
  const afterChange = [...dispatches]
  await vi.runAllTimersAsync()
  await queued

  expect(afterChange).toEqual([0, 1_000])
})

test('lowering concurrency while raising the minute budget still bounds calls already waiting for rate capacity', async () => {
  vi.useFakeTimers()
  onTestFinished(() => vi.useRealTimers())
  const registry = new ProviderRegistry()
  registerQuota(registry, 3, 1)
  const gate = getSharedProviderExecutionGate('gemini', 3, 1)
  await gate.run(async () => {})
  let active = 0
  let maxSeen = 0
  const started: number[] = []
  const releases = new Map<number, () => void>()
  const executions = [0, 1].map(id => gate.run(async () => {
    active++
    maxSeen = Math.max(maxSeen, active)
    started.push(id)
    await new Promise<void>(resolve => releases.set(id, resolve))
    active--
  }))
  await vi.advanceTimersByTimeAsync(0)
  registerQuota(registry, 1, 3)
  await vi.advanceTimersByTimeAsync(0)
  const afterChange = [...started]
  releases.get(0)?.()
  await vi.advanceTimersByTimeAsync(0)
  const afterFirstRelease = [...started]
  releases.get(1)?.()
  await Promise.all(executions)

  expect(afterChange).toEqual([0])
  expect(afterFirstRelease).toEqual([0, 1])
  expect(maxSeen).toBe(1)
})
