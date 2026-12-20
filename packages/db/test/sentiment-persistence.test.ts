import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { and, eq, sql } from 'drizzle-orm'
import { expect, onTestFinished, test, vi } from 'vitest'
import {
  auditLog, createClient, migrate, MIGRATION_VERSIONS, projects, runs, querySnapshots,
  SentimentRepository, SentimentIdempotencyConflict, recordSentimentCompletion,
  sentimentDefinitions, sentimentSettings, sentimentCompletionReceipts, sentimentJobs,
  sentimentWorkItems, sentimentJobItems, sentimentResults, sentimentAttempts, llmUsageEvents,
} from '../src/index.js'
import { createSchemaFixture, createTestDatabase } from './fixture.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

const NOW = '2026-09-28T12:00:00.000Z'
const SENTIMENT_MIGRATION = MIGRATION_VERSIONS.find(v => v.name === 'sentiment-durable-assessments')!.version
const LATER = '2026-09-28T12:01:00.000Z'

// Only the lease, restart and crash scenarios need a second connection.
function diskFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-sentiment-'))
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }))
  const db = createTestDatabase(path.join(dir, 'test.db'))
  onTestFinished(() => { db.$client.close() })
  return { ...fixture(false, db), dir }
}

function fixture(upgrade = false, db = createSchemaFixture(upgrade ? SENTIMENT_MIGRATION - 1 : undefined)) {
  // Physical columns, not Drizzle: the upgrade path seeds a pre-sentiment schema,
  // and Drizzle names every current `projects`, `runs` and `query_snapshots`
  // column (see test/legacy-rows.ts).
  insertLegacyProject(db, { id: 'p', name: 'project', displayName: 'Project', canonicalDomain: 'example.com', createdAt: NOW })
  insertLegacyRow(db, 'runs', { id: 'r', project_id: 'p', status: 'completed', created_at: NOW })
  insertLegacyRow(db, 'query_snapshots', { id: 's', run_id: 'r', provider: 'openai', citation_state: 'cited', answer_text: 'A is excellent. B is poor.', created_at: NOW })
  if (upgrade) migrate(db)
  const repo = new SentimentRepository(db)
  repo.putDefinition({ id: 'd', contentHash: 'hash-d', requestedModel: 'jev-1.13.0', definition: { themes: [{ id: 'quality' }], preprocessingVersion: '1' }, createdAt: NOW })
  repo.configure({ projectId: 'p', enabled: true, evaluationDefinitionId: 'd', configuration: { preset: 'default' }, now: NOW })
  const work = { runId: 'r', snapshotId: 's', sourceTextHash: 'text-hash', subjectHash: 'subject-a', input: { text: 'A is excellent. B is poor.', subject: { name: 'A', aliases: ['A Apartments'] } }, edges: [{ market: 'new-york' }] }
  const admission = { projectId: 'p', action: 'backfill', origin: 'backfill', enablementEpoch: 1, evaluationDefinitionId: 'd', idempotencyKey: 'key', payloadHash: 'payload', actor: 'admin', selection: { runIds: ['r'] }, work: [work], now: NOW }
  return { db, repo, work, admission }
}

test('fresh and upgraded storage preserves definitions through repeated migration', () => {
  for (const upgrade of [false, true]) {
    const { db, repo } = fixture(upgrade)
    migrate(db)
    expect(db.select().from(sentimentDefinitions).all()).toHaveLength(1)
    expect(repo.getSettings('p')).toMatchObject({ enabled: true, enablementEpoch: 1, completionBoundary: 0, evaluationDefinitionId: 'd' })
  }
}, 30_000)

test('definition content is immutable and idempotent', () => {
  const { db, repo } = fixture()
  const definition = db.select().from(sentimentDefinitions).get()!
  expect(repo.putDefinition(definition)).toEqual(definition)
  expect(() => repo.putDefinition({ ...definition, definition: { changed: true } })).toThrow(/immutable/i)
  expect(() => db.update(sentimentDefinitions).set({ contentHash: 'changed' }).run()).toThrow(/immutable/i)
})

test('admission deduplicates key+canonical payload and conflicts before changing work', () => {
  const { db, repo, admission } = fixture()
  const first = repo.admitJob(admission)
  expect(repo.admitJob(admission).id).toBe(first.id)
  expect(repo.lookupJob('p', 'backfill', 'key', 'payload')?.id).toBe(first.id)
  expect(() => repo.admitJob({ ...admission, payloadHash: 'other' })).toThrow(SentimentIdempotencyConflict)
  expect(db.select().from(sentimentJobs).all()).toHaveLength(1)
  expect(db.select().from(sentimentWorkItems).all()).toHaveLength(1)
})

test('assessment identity separates subject, text and evaluator while jobs share one lease', () => {
  const { db, repo, admission, work } = fixture()
  repo.admitJob(admission)
  repo.admitJob({ ...admission, idempotencyKey: 'key2' })
  repo.admitJob({ ...admission, idempotencyKey: 'key3', work: [{ ...work, subjectHash: 'subject-b' }, { ...work, sourceTextHash: 'text-v2' }] })
  repo.putDefinition({ id: 'd2', contentHash: 'hash-d2', requestedModel: 'jev-1.13.0', definition: { themes: ['new-theme'] }, createdAt: NOW })
  repo.admitJob({ ...admission, idempotencyKey: 'key4', evaluationDefinitionId: 'd2' })
  expect(db.select().from(sentimentWorkItems).all()).toHaveLength(4)
  expect(db.select().from(sentimentJobItems).all()).toHaveLength(5)
  const claimed = repo.claim({ owner: 'worker-1', now: NOW, leaseMs: 30_000 })!
  expect(claimed.leaseOwner).toBe('worker-1')
  expect(repo.claim({ owner: 'worker-2', now: NOW, leaseMs: 30_000 })?.id).not.toBe(claimed.id)
})

test('concurrent database connections cannot claim one assessment twice and expired leases recover', () => {
  const { repo, admission, dir } = diskFixture()
  repo.admitJob(admission)
  const secondDb = createClient(path.join(dir, 'test.db'))
  onTestFinished(() => { secondDb.$client.close() })
  const second = new SentimentRepository(secondDb)
  const first = repo.claim({ owner: 'first', now: NOW, leaseMs: 30_000 })!
  expect(second.claim({ owner: 'second', now: NOW, leaseMs: 30_000 })).toBeUndefined()
  expect(second.claim({ owner: 'second', now: LATER, leaseMs: 30_000 })?.id).toBe(first.id)
  expect(repo.completeWork({ workItemId: first.id, owner: 'first', outcome: 'favorable', result: {}, returnedModel: 'jev-1.13.0', now: LATER })).toBe(false)
})

test('results are unique, preserve opposite subject judgments and are reused without dispatch', () => {
  const { db, repo, admission, work } = fixture()
  repo.admitJob({ ...admission, work: [work, { ...work, subjectHash: 'subject-b' }] })
  for (const outcome of ['favorable', 'unfavorable']) {
    const claimed = repo.claim({ owner: 'worker', now: NOW, leaseMs: 30_000 })!
    expect(repo.completeWork({ workItemId: claimed.id, owner: 'worker', outcome, result: { outcome }, returnedModel: 'jev-1.13.0', now: NOW })).toBe(true)
    expect(repo.completeWork({ workItemId: claimed.id, owner: 'worker', outcome, result: { outcome }, returnedModel: 'jev-1.13.0', now: NOW })).toBe(false)
  }
  repo.admitJob({ ...admission, idempotencyKey: 'second-job' })
  expect(repo.claim({ owner: 'worker', now: NOW, leaseMs: 30_000 })).toBeUndefined()
  expect(db.$client.prepare("UPDATE sentiment_results SET work_item_id = work_item_id WHERE outcome = 'favorable'").run().changes).toBe(1)
  // A null child key bypasses SQLite's entire composite foreign key.
  for (const statement of [
    "INSERT INTO sentiment_results (project_id, outcome, result, completed_at) SELECT project_id, outcome, result, completed_at FROM sentiment_results LIMIT 1",
    "UPDATE sentiment_results SET work_item_id = NULL WHERE outcome = 'favorable'",
  ]) {
    expect.soft(() => db.$client.exec(statement)).toThrowError(expect.objectContaining({
      code: 'SQLITE_CONSTRAINT_TRIGGER',
      message: 'Sentiment result requires a work item',
    }))
  }
  expect(db.select().from(sentimentResults).all().map(r => r.outcome).sort()).toEqual(['favorable', 'unfavorable'])
})

test('retries persist timing; actual attempts preserve reported and unknown usage separately', () => {
  const { db, repo, admission } = fixture()
  repo.admitJob(admission)
  const claimed = repo.claim({ owner: 'worker', now: NOW, leaseMs: 30_000 })!
  const attempt = repo.startAttempt({ workItemId: claimed.id, owner: 'worker', requestedModel: 'jev-1.13.0', now: NOW })!
  repo.finishAttempt({ attemptId: attempt.id, now: NOW, returnedModel: null, usageStatus: 'unknown', safeFailure: 'timeout-after-transmission' })
  repo.failWork({ workItemId: claimed.id, owner: 'worker', now: NOW, errorCode: 'timeout', retryAt: LATER })
  expect(repo.claim({ owner: 'worker', now: NOW, leaseMs: 30_000 })).toBeUndefined()
  repo.claim({ owner: 'worker', now: LATER, leaseMs: 30_000 })
  const attempt2 = repo.startAttempt({ workItemId: claimed.id, owner: 'worker', requestedModel: 'jev-1.13.0', now: LATER })!
  repo.finishAttempt({ attemptId: attempt2.id, now: LATER, returnedModel: 'jev-1.13.0', usageStatus: 'reported', usage: { inputTokens: 1000, outputTokens: 50, costMillicents: 4 } })
  repo.finishAttempt({ attemptId: attempt2.id, now: LATER, returnedModel: 'jev-1.13.0', usageStatus: 'reported', usage: { inputTokens: 1000, outputTokens: 50, costMillicents: 4 } })
  expect(db.select().from(sentimentAttempts).all().map(a => a.usageStatus)).toEqual(['unknown', 'reported'])
  expect(db.select().from(llmUsageEvents).all()).toHaveLength(1)
  expect(db.select().from(llmUsageEvents).get()).toMatchObject({ provider: 'typesafe', inputTokens: 1000, outputTokens: 50, metadata: { sentimentAttemptId: attempt2.id, usageStatus: 'reported' } })
})

test('disable cancels selected work; reenabling cannot resume it; explicit backfill preserves old cancellations', () => {
  const { db, repo, admission } = fixture()
  const original = repo.admitJob(admission)
  repo.configure({ projectId: 'p', enabled: false, evaluationDefinitionId: 'd', configuration: {}, now: NOW })
  expect(repo.claim({ owner: 'worker', now: NOW, leaseMs: 30_000 })).toBeUndefined()
  repo.configure({ projectId: 'p', enabled: true, evaluationDefinitionId: 'd', configuration: {}, now: LATER })
  expect(repo.claim({ owner: 'worker', now: LATER, leaseMs: 30_000 })).toBeUndefined()
  repo.admitJob({ ...admission, idempotencyKey: 'explicit', enablementEpoch: 2, allowReplayCanceled: true, now: LATER })
  expect(repo.claim({ owner: 'worker', now: LATER, leaseMs: 30_000 })).toBeDefined()
  expect(db.select().from(sentimentJobItems).where(eq(sentimentJobItems.jobId, original.id)).get()).toMatchObject({ canceledAt: NOW, cancellationReason: 'project-disabled', enablementEpoch: 1 })
})

test('an already transmitted response records usage and result after disable without uncanceling work', () => {
  const { db, repo, admission } = fixture()
  repo.admitJob(admission)
  const claimed = repo.claim({ owner: 'worker', now: NOW, leaseMs: 30_000 })!
  const attempt = repo.startAttempt({ workItemId: claimed.id, owner: 'worker', requestedModel: 'jev-1.13.0', now: NOW })!
  repo.configure({ projectId: 'p', enabled: false, evaluationDefinitionId: 'd', configuration: {}, now: NOW })
  repo.finishAttempt({ attemptId: attempt.id, now: LATER, returnedModel: 'jev-1.13.0', usageStatus: 'reported', usage: { inputTokens: 100, outputTokens: 0, costMillicents: 1 } })
  expect(repo.completeWork({ workItemId: claimed.id, owner: 'worker', outcome: 'favorable', result: { outcome: 'favorable' }, returnedModel: 'jev-1.13.0', now: LATER })).toBe(true)
  expect(db.select().from(sentimentWorkItems).get()?.status).toBe('canceled')
  expect(db.select().from(sentimentResults).all()).toHaveLength(1)
})

test('completion receipts order old partial fills after enablement and share source transaction rollback', () => {
  const { db, repo } = fixture()
  expect(repo.getSettings('p')?.completionBoundary).toBe(0)
  const receipt = db.transaction(tx => recordSentimentCompletion(tx, { projectId: 'p', runId: 'r', completionKey: 'fill:1', completedAt: LATER, fillOrigin: 'fill-1' }))!
  expect(receipt.sequence).toBeGreaterThan(0)
  expect(recordSentimentCompletion(db, { projectId: 'p', runId: 'r', completionKey: 'fill:1', completedAt: LATER, fillOrigin: 'fill-1' })?.sequence).toBe(receipt.sequence)
  expect(() => db.transaction(tx => {
    recordSentimentCompletion(tx, { projectId: 'p', runId: 'r', completionKey: 'fill:2', completedAt: LATER })
    throw new Error('rollback')
  })).toThrow('rollback')
  expect(db.select().from(sentimentCompletionReceipts).all()).toHaveLength(1)
  repo.configure({ projectId: 'p', enabled: false, evaluationDefinitionId: 'd', configuration: {}, now: LATER })
  repo.configure({ projectId: 'p', enabled: true, evaluationDefinitionId: 'd', configuration: {}, now: LATER })
  expect(repo.getSettings('p')?.completionBoundary).toBe(receipt.sequence)
  db.update(runs).set({ trigger: 'probe' }).where(eq(runs.id, 'r')).run()
  expect(recordSentimentCompletion(db, { projectId: 'p', runId: 'r', completionKey: 'probe', completedAt: LATER })).toBeUndefined()
})

test('snapshot/run/project isolation is enforced and deleting source removes stored evidence', () => {
  const { db, repo, admission, work } = fixture()
  db.insert(projects).values({ id: 'other', name: 'other', displayName: 'Other', canonicalDomain: 'other.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW }).run()
  db.insert(runs).values({ id: 'other-run', projectId: 'other', status: 'completed', createdAt: NOW }).run()
  db.insert(querySnapshots).values({ id: 'other-snapshot', runId: 'other-run', provider: 'openai', citationState: 'cited', createdAt: NOW }).run()
  expect(() => repo.admitJob({ ...admission, work: [{ ...work, snapshotId: 'other-snapshot' }] })).toThrow(/FOREIGN KEY/i)
  expect(db.select().from(sentimentJobs).all()).toHaveLength(0)
  repo.admitJob(admission)
  const claimed = repo.claim({ owner: 'worker', now: NOW, leaseMs: 30_000 })!
  repo.completeWork({ workItemId: claimed.id, owner: 'worker', outcome: 'favorable', result: { quote: 'A is excellent.' }, returnedModel: 'jev-1.13.0', now: NOW })
  db.delete(querySnapshots).where(eq(querySnapshots.id, 's')).run()
  expect(db.select().from(sentimentResults).all()).toHaveLength(0)
  expect(db.select().from(sentimentWorkItems).all()).toHaveLength(0)
  db.delete(projects).where(eq(projects.id, 'p')).run()
  expect(db.select().from(sentimentJobs).all()).toHaveLength(0)
  expect(db.select().from(sentimentSettings).all()).toHaveLength(0)
})

test('frozen subject input remains unchanged after current project configuration changes', () => {
  const { db, repo, admission, work } = fixture()
  repo.admitJob(admission)
  db.update(projects).set({ displayName: 'Renamed', aliases: ['Different'] }).where(eq(projects.id, 'p')).run()
  expect(db.select().from(sentimentWorkItems).where(and(eq(sentimentWorkItems.projectId, 'p'), eq(sentimentWorkItems.snapshotId, 's'))).get()?.input).toEqual(work.input)
  expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([])
})

test('explicit backfill after reenable retains the transmitted request lease and old cancellation', () => {
  const { db, repo, admission } = fixture()
  const original = repo.admitJob(admission)
  const claimed = repo.claim({ owner: 'original-attempt', now: NOW, leaseMs: 120_000 })!
  repo.startAttempt({ workItemId: claimed.id, owner: 'original-attempt', requestedModel: 'jev-1.13.0', now: NOW })
  repo.configure({ projectId: 'p', enabled: false, evaluationDefinitionId: 'd', configuration: {}, now: NOW })
  repo.configure({ projectId: 'p', enabled: true, evaluationDefinitionId: 'd', configuration: {}, now: LATER })
  const replay = repo.admitJob({ ...admission, idempotencyKey: 'explicit-retry', enablementEpoch: 2, now: LATER, allowReplayCanceled: true })
  expect(db.select().from(sentimentWorkItems).get()).toMatchObject({ attemptCount: 1, attemptBudgetStart: 0 })
  expect(repo.claim({ owner: 'second-attempt', now: LATER, leaseMs: 30_000 })).toBeUndefined()
  expect(repo.completeWork({ workItemId: claimed.id, owner: 'original-attempt', outcome: 'favorable', result: { outcome: 'favorable' }, returnedModel: 'jev-1.13.0', now: LATER })).toBe(true)
  expect(repo.getJob('p', replay.id)?.state).toBe('complete')
  expect(repo.getJob('p', original.id)?.state).toBe('canceled')
  expect(db.select().from(sentimentJobItems).where(eq(sentimentJobItems.jobId, original.id)).get()?.canceledAt).toBe(NOW)
})

test('request, token and concurrency reservations are atomic across projects', () => {
  const { db, repo, admission, work } = fixture()
  db.insert(projects).values({ id: 'q', name: 'second', displayName: 'Second', canonicalDomain: 'second.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW }).run()
  db.insert(runs).values({ id: 'r2', projectId: 'q', status: 'completed', createdAt: NOW }).run()
  db.insert(querySnapshots).values({ id: 's2', runId: 'r2', provider: 'openai', citationState: 'cited', createdAt: NOW }).run()
  repo.configure({ projectId: 'q', enabled: true, evaluationDefinitionId: 'd', configuration: {}, now: NOW })
  repo.admitJob(admission)
  repo.admitJob({ ...admission, projectId: 'q', work: [{ ...work, runId: 'r2', snapshotId: 's2' }] })
  const first = repo.claim({ owner: 'first', projectId: 'p', now: NOW, leaseMs: 120_000, maxConcurrent: 1 })!
  expect(repo.claim({ owner: 'second', projectId: 'q', now: NOW, leaseMs: 120_000, maxConcurrent: 1 })).toBeUndefined()
  const second = repo.claim({ owner: 'second', projectId: 'q', now: NOW, leaseMs: 120_000, maxConcurrent: 2 })!
  expect(repo.startAttempt({ workItemId: first.id, owner: 'first', now: NOW, requestedModel: 'jev-1.13.0', estimatedInputTokens: 800, maxRequestsPerMinute: 1, maxInputTokensPerMinute: 1000 })).toBeDefined()
  expect(repo.startAttempt({ workItemId: second.id, owner: 'second', now: NOW, requestedModel: 'jev-1.13.0', estimatedInputTokens: 100, maxRequestsPerMinute: 1 })).toBeUndefined()
  expect(repo.startAttempt({ workItemId: second.id, owner: 'second', now: NOW, requestedModel: 'jev-1.13.0', estimatedInputTokens: 300, maxInputTokensPerMinute: 1000 })).toBeUndefined()
  expect(repo.startAttempt({ workItemId: second.id, owner: 'second', now: LATER, requestedModel: 'jev-1.13.0', estimatedInputTokens: 300, maxRequestsPerMinute: 1, maxInputTokensPerMinute: 1000 })).toBeDefined()
})

test('source deletion cannot rewind enablement completion sequence', () => {
  const { db, repo } = fixture()
  const receipt = recordSentimentCompletion(db, { projectId: 'p', runId: 'r', completionKey: 'original', completedAt: NOW })!
  db.delete(runs).where(eq(runs.id, 'r')).run()
  expect(db.select().from(sentimentCompletionReceipts).all()).toHaveLength(0)
  repo.configure({ projectId: 'p', enabled: false, evaluationDefinitionId: 'd', configuration: {}, now: NOW })
  repo.configure({ projectId: 'p', enabled: true, evaluationDefinitionId: 'd', configuration: {}, now: LATER })
  expect(repo.getSettings('p')?.completionBoundary).toBe(receipt.sequence)
  db.insert(runs).values({ id: 'new-run', projectId: 'p', status: 'completed', createdAt: LATER }).run()
  const next = recordSentimentCompletion(db, { projectId: 'p', runId: 'new-run', completionKey: 'new', completedAt: LATER })!
  expect(next.sequence).toBeGreaterThan(receipt.sequence)
})

test('disabled but transmitted requests still consume install concurrency until lease expiry', () => {
  const { repo, admission, work } = fixture()
  repo.admitJob(admission)
  const first = repo.claim({ owner: 'outbound', now: NOW, leaseMs: 120_000 })!
  repo.startAttempt({ workItemId: first.id, owner: 'outbound', now: NOW, requestedModel: 'jev-1.13.0' })
  repo.configure({ projectId: 'p', enabled: false, evaluationDefinitionId: 'd', configuration: {}, now: NOW })
  repo.configure({ projectId: 'p', enabled: true, evaluationDefinitionId: 'd', configuration: {}, now: LATER })
  repo.admitJob({ ...admission, idempotencyKey: 'different-subject', enablementEpoch: 2, work: [{ ...work, subjectHash: 'different' }], now: LATER })
  expect(repo.claim({ owner: 'new', now: LATER, leaseMs: 30_000, maxConcurrent: 1 })).toBeUndefined()
  repo.completeWork({ workItemId: first.id, owner: 'outbound', outcome: 'favorable', result: {}, returnedModel: 'jev-1.13.0', now: LATER })
  expect(repo.claim({ owner: 'new', now: LATER, leaseMs: 30_000, maxConcurrent: 1 })).toBeDefined()
})

test('observed install disable survives restart and resume excludes its completion interval', () => {
  const { db, repo, admission, dir } = diskFixture()
  repo.admitJob(admission)
  expect(repo.suspendInstall(NOW)).toBe(1)
  expect(repo.suspendInstall(NOW)).toBe(0)
  expect(repo.getSettings('p')).toMatchObject({ enabled: true, installSuspended: true, enablementEpoch: 1 })
  const during = recordSentimentCompletion(db, { projectId: 'p', runId: 'r', completionKey: 'during-disabled', completedAt: LATER })!
  const reopenedDb = createClient(path.join(dir, 'test.db'))
  onTestFinished(() => { reopenedDb.$client.close() })
  const reopened = new SentimentRepository(reopenedDb)
  expect(reopened.claim({ owner: 'restarted', now: LATER, leaseMs: 30_000 })).toBeUndefined()
  expect(() => reopened.admitJob({ ...admission, idempotencyKey: 'new' })).toThrow(/disabled/i)
  expect(reopened.resumeInstall(LATER)).toBe(1)
  expect(reopened.resumeInstall(LATER)).toBe(0)
  expect(reopened.getSettings('p')).toMatchObject({ enabled: true, installSuspended: false, enablementEpoch: 2, completionBoundary: during.sequence })
  expect(reopened.claim({ owner: 'restarted', now: LATER, leaseMs: 30_000 })).toBeUndefined()
  expect(db.select().from(sentimentJobs).get()).toMatchObject({ state: 'canceled', cancellationReason: 'install-disabled' })
})


test('configuration and admissions audit atomically and duplicate admission adds no audit row', () => {
  const { db, repo, admission, work } = fixture()
  const configured = db.select().from(auditLog).where(eq(auditLog.action, 'sentiment.settings-configured')).all()
  expect(configured).toHaveLength(1)
  repo.configure({ projectId: 'p', enabled: true, evaluationDefinitionId: 'd', configuration: {}, now: NOW, actor: 'user:admin' })
  expect(db.select().from(auditLog).where(eq(auditLog.actor, 'user:admin')).get()?.action).toBe('sentiment.settings-configured')
  expect(() => repo.admitJob({ ...admission, work: [{ ...work, snapshotId: 'missing' }] })).toThrow()
  expect(db.select().from(auditLog).where(eq(auditLog.action, 'sentiment.job-admitted')).all()).toHaveLength(0)
  const first = repo.admitJob(admission)
  repo.admitJob(admission)
  const audits = db.select().from(auditLog).where(eq(auditLog.action, 'sentiment.job-admitted')).all()
  expect(audits).toHaveLength(1)
  expect(audits[0]).toMatchObject({ actor: 'admin', projectId: 'p', entityId: first.id })
  expect(audits[0].diff).not.toContain('payload')
})


test('crash recovery preserves the started attempt budget and explicit replay renews it without losing receipts', () => {
  const { db, repo, admission, dir } = diskFixture()
  repo.admitJob(admission)
  const claimed = repo.claim({ owner: 'crashed', now: NOW, leaseMs: 30_000 })!
  const first = repo.startAttempt({ workItemId: claimed.id, owner: 'crashed', requestedModel: 'jev-1.13.0', now: NOW, maxAttempts: 1 })!
  // A process loss leaves the transmitted attempt's completion and billing unknown.
  const secondDb = createClient(path.join(dir, 'test.db'))
  onTestFinished(() => { secondDb.$client.close() })
  const restarted = new SentimentRepository(secondDb)
  const recovered = restarted.claim({ owner: 'restarted', now: LATER, leaseMs: 30_000 })!
  expect(recovered).toMatchObject({ attemptCount: 1, attemptBudgetStart: 0 })
  expect(restarted.startAttempt({ workItemId: claimed.id, owner: 'restarted', requestedModel: 'jev-1.13.0', now: LATER, maxAttempts: 1 })).toBeUndefined()
  restarted.failWork({ workItemId: claimed.id, owner: 'restarted', now: LATER, errorCode: 'retry-budget-exhausted' })
  restarted.admitJob({ ...admission, idempotencyKey: 'ordinary', now: LATER })
  expect(restarted.claim({ owner: 'ordinary', now: LATER, leaseMs: 30_000 })).toBeUndefined()
  restarted.admitJob({ ...admission, idempotencyKey: 'explicit', now: LATER, allowReplayCanceled: true })
  expect(restarted.claim({ owner: 'authorized', now: LATER, leaseMs: 30_000 })).toMatchObject({ attemptCount: 1, attemptBudgetStart: 1 })
  const second = restarted.startAttempt({ workItemId: claimed.id, owner: 'authorized', requestedModel: 'jev-1.13.0', now: LATER, maxAttempts: 1 })!
  expect(second.attemptNumber).toBe(2)
  expect(db.select().from(sentimentAttempts).all()).toHaveLength(2)
  expect(db.select().from(sentimentAttempts).where(eq(sentimentAttempts.id, first.id)).get()).toMatchObject({ completedAt: null, usageStatus: 'unknown' })
  expect(db.select().from(llmUsageEvents).all()).toHaveLength(0)
})

/** SQL text and rows returned by every statement `action` prepares. */
function recordStatements(db: ReturnType<typeof createClient>, action: () => void) {
  const client = db.$client
  const prepare = client.prepare.bind(client)
  const statements: string[] = []
  let rows = 0
  const spy = vi.spyOn(client, 'prepare').mockImplementation(((source: string) => {
    statements.push(source)
    const statement = prepare(source)
    const all = statement.all.bind(statement), get = statement.get.bind(statement)
    statement.all = ((...args: unknown[]) => { const result = all(...args); rows += result.length; return result }) as typeof statement.all
    statement.get = ((...args: unknown[]) => { const result = get(...args); if (result !== undefined) rows++; return result }) as typeof statement.get
    return statement
  }) as typeof client.prepare)
  try { action() } finally { spy.mockRestore() }
  return { statements, rows }
}

function bucketOf(status: string, canceledAt: string | null) {
  return canceledAt ? 'canceled' : status === 'waiting-to-retry' ? 'pending' : status
}

/** The stored counters and state must equal a full recount of each job's membership. */
function expectJobsMatchMembership(db: ReturnType<typeof createClient>) {
  for (const job of db.select().from(sentimentJobs).all()) {
    const buckets = db.select({ status: sentimentWorkItems.status, canceledAt: sentimentJobItems.canceledAt }).from(sentimentJobItems)
      .innerJoin(sentimentWorkItems, eq(sentimentWorkItems.id, sentimentJobItems.workItemId)).where(eq(sentimentJobItems.jobId, job.id)).all()
      .map(member => bucketOf(member.status, member.canceledAt))
    const count = (bucket: string) => buckets.filter(value => value === bucket).length
    expect({ pending: job.pendingItems, running: job.runningItems, completed: job.completedItems, failed: job.failedItems, canceled: job.canceledItems }, job.idempotencyKey)
      .toEqual({ pending: count('pending'), running: count('running'), completed: count('completed'), failed: count('failed'), canceled: count('canceled') })
    if (job.state === 'canceled') continue
    const expected = buckets.every(bucket => bucket === 'completed') ? 'complete' : buckets.includes('running') ? 'running'
      : buckets.includes('pending') ? 'pending' : buckets.every(bucket => bucket === 'canceled') ? 'canceled'
        : buckets.every(bucket => bucket === 'failed') ? 'failed' : 'partial'
    expect(job.state, job.idempotencyKey).toBe(expected)
  }
}

test('job counters and state stay equal to a full recount through retries, sharing, cancellation and replay', () => {
  const { db, repo, admission, work } = fixture()
  for (const id of ['s2', 's3']) db.insert(querySnapshots).values({ id, runId: 'r', provider: 'openai', citationState: 'cited', createdAt: NOW }).run()
  const items = ['s', 's2', 's3'].map(snapshotId => ({ ...work, snapshotId }))
  repo.admitJob({ ...admission, work: items })
  repo.admitJob({ ...admission, idempotencyKey: 'shared', work: items.slice(0, 2) })
  expectJobsMatchMembership(db)
  const first = repo.claim({ owner: 'w1', now: NOW, leaseMs: 30_000 })!
  expectJobsMatchMembership(db)
  repo.failWork({ workItemId: first.id, owner: 'w1', now: NOW, errorCode: 'retry', retryAt: NOW })
  expectJobsMatchMembership(db)
  const retried = repo.claim({ owner: 'w2', now: NOW, leaseMs: 30_000 })!
  repo.completeWork({ workItemId: retried.id, owner: 'w2', outcome: 'favorable', result: {}, returnedModel: 'jev-1.13.0', now: NOW })
  expectJobsMatchMembership(db)
  const failing = repo.claim({ owner: 'w3', now: NOW, leaseMs: 30_000 })!
  repo.failWork({ workItemId: failing.id, owner: 'w3', now: NOW, errorCode: 'exhausted' })
  expectJobsMatchMembership(db)
  repo.admitJob({ ...admission, idempotencyKey: 'replay-failed', work: items, allowReplayCanceled: true })
  expectJobsMatchMembership(db)
  const inFlight = repo.claim({ owner: 'w4', now: NOW, leaseMs: 30_000 })!
  repo.configure({ projectId: 'p', enabled: false, evaluationDefinitionId: 'd', configuration: {}, now: LATER })
  expectJobsMatchMembership(db)
  repo.completeWork({ workItemId: inFlight.id, owner: 'w4', outcome: 'favorable', result: {}, returnedModel: 'jev-1.13.0', now: LATER })
  expectJobsMatchMembership(db)
  repo.configure({ projectId: 'p', enabled: true, evaluationDefinitionId: 'd', configuration: {}, now: LATER })
  repo.admitJob({ ...admission, idempotencyKey: 'replay-canceled', enablementEpoch: 2, work: items, allowReplayCanceled: true, now: LATER })
  expectJobsMatchMembership(db)
  for (let claimed = repo.claim({ owner: 'w5', now: LATER, leaseMs: 30_000 }); claimed; claimed = repo.claim({ owner: 'w5', now: LATER, leaseMs: 30_000 })) {
    repo.completeWork({ workItemId: claimed.id, owner: 'w5', outcome: 'favorable', result: {}, returnedModel: 'jev-1.13.0', now: LATER })
    expectJobsMatchMembership(db)
  }
  expect(db.select({ key: sentimentJobs.idempotencyKey, state: sentimentJobs.state }).from(sentimentJobs).all().sort((a, b) => a.key.localeCompare(b.key)))
    .toEqual([
      { key: 'key', state: 'canceled' }, { key: 'replay-canceled', state: 'complete' },
      { key: 'replay-failed', state: 'canceled' }, { key: 'shared', state: 'canceled' },
    ])
})

test('claim, completion and failure read a bounded number of rows however large the job is', () => {
  const { db, repo, admission, work } = fixture()
  const snapshots = Array.from({ length: 200 }, (_, index) => `bulk-${index}`)
  for (const id of snapshots) db.insert(querySnapshots).values({ id, runId: 'r', provider: 'openai', citationState: 'cited', createdAt: NOW }).run()
  const job = repo.admitJob({ ...admission, work: snapshots.map(snapshotId => ({ ...work, snapshotId })) })
  let claimed!: NonNullable<ReturnType<typeof repo.claim>>
  expect(recordStatements(db, () => { claimed = repo.claim({ owner: 'w', now: NOW, leaseMs: 30_000, maxConcurrent: 2 })! }).rows).toBeLessThan(10)
  expect(recordStatements(db, () => repo.completeWork({ workItemId: claimed.id, owner: 'w', outcome: 'favorable', result: {}, returnedModel: 'jev-1.13.0', now: NOW })).rows).toBeLessThan(10)
  const next = repo.claim({ owner: 'w', now: NOW, leaseMs: 30_000 })!
  expect(recordStatements(db, () => repo.failWork({ workItemId: next.id, owner: 'w', now: NOW, errorCode: 'retry', retryAt: LATER })).rows).toBeLessThan(10)
  expect(repo.getJob('p', job.id)).toMatchObject({ state: 'pending', pendingItems: 199, completedItems: 1, runningItems: 0 })
  expectJobsMatchMembership(db)
})

test('the install concurrency count reads only leased rows through a partial index', () => {
  const { db, repo, admission } = fixture()
  repo.admitJob(admission)
  const { statements } = recordStatements(db, () => repo.claim({ owner: 'w', now: NOW, leaseMs: 30_000, maxConcurrent: 2 }))
  const count = statements.find(statement => /count\(\*\)/i.test(statement) && statement.includes('lease_owner'))!
  const plan = db.$client.prepare(`EXPLAIN QUERY PLAN ${count}`).all(...count.split('?').slice(1).map(() => NOW)) as Array<{ detail: string }>
  expect(plan.map(step => step.detail).join('\n')).toMatch(/USING (COVERING )?INDEX idx_sentiment_work_lease/)
})

test('every cascading sentiment foreign key has an index for the child lookup', () => {
  const { db } = fixture()
  const tables = db.all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'sentiment_%'`)
  const scanned: string[] = []
  let checked = 0
  for (const { name } of tables) {
    const keys = db.$client.prepare(`PRAGMA foreign_key_list(${name})`).all() as Array<{ id: number; from: string; on_delete: string }>
    for (const id of new Set(keys.filter(key => key.on_delete === 'CASCADE').map(key => key.id))) {
      const columns = keys.filter(key => key.id === id).map(key => key.from)
      const plan = db.$client.prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM ${name} WHERE ${columns.map(column => `${column} = ?`).join(' AND ')}`)
        .all(...columns.map(() => 'x')) as Array<{ detail: string }>
      checked++
      if (plan.some(step => step.detail.startsWith('SCAN'))) scanned.push(`${name}(${columns.join(', ')})`)
    }
  }
  expect(checked).toBeGreaterThanOrEqual(9)
  expect(scanned).toEqual([])
})

test('automatic work dispatches ahead of backfills and projects take turns within a tier', () => {
  const { db, repo, admission, work } = fixture()
  const LATEST = '2026-09-28T12:02:00.000Z'
  db.insert(projects).values({ id: 'q', name: 'second', displayName: 'Second', canonicalDomain: 'second.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW }).run()
  db.insert(runs).values({ id: 'r2', projectId: 'q', status: 'completed', createdAt: NOW }).run()
  for (const id of ['s-a', 's-b', 's-c']) db.insert(querySnapshots).values({ id, runId: 'r', provider: 'openai', citationState: 'cited', createdAt: NOW }).run()
  for (const id of ['s2-a', 's2-b']) db.insert(querySnapshots).values({ id, runId: 'r2', provider: 'openai', citationState: 'cited', createdAt: NOW }).run()
  repo.configure({ projectId: 'q', enabled: true, evaluationDefinitionId: 'd', configuration: {}, now: NOW })
  repo.admitJob({ ...admission, idempotencyKey: 'history-p', work: ['s', 's-a', 's-b'].map(snapshotId => ({ ...work, snapshotId })), now: NOW })
  repo.admitJob({ ...admission, projectId: 'q', idempotencyKey: 'history-q', work: ['s2-a', 's2-b'].map(snapshotId => ({ ...work, runId: 'r2', snapshotId })), now: LATER })
  repo.admitJob({ ...admission, action: 'automatic', origin: 'automatic', idempotencyKey: 'sweep-p', work: [{ ...work, snapshotId: 's-c' }], now: LATEST })
  const order: string[] = []
  for (let claimed = repo.claim({ owner: 'w', now: LATEST, leaseMs: 30_000 }); claimed; claimed = repo.claim({ owner: 'w', now: LATEST, leaseMs: 30_000 })) {
    order.push(order.length ? claimed.projectId : `${claimed.projectId}:${claimed.snapshotId}`)
    repo.completeWork({ workItemId: claimed.id, owner: 'w', outcome: 'favorable', result: {}, returnedModel: 'jev-1.13.0', now: LATEST })
  }
  // Oldest-first would have drained p's three backfill items before q or p's newest sweep.
  expect(order).toEqual(['p:s-c', 'q', 'p', 'q', 'p', 'p'])
})
