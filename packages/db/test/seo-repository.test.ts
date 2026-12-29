import { expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { SeoAdapterOutcomes, SeoCapabilities, SeoRunStatuses, emptySeoResults, type SeoAdapterResult, type SeoProfileInput } from '@canonry/canonry-contracts'
import { createSchemaFixture } from './fixture.js'
import { currentSeoTaskCondition, currentSeoTasks, projects, runs, SeoRepository, seoBudgets, seoJobs, seoProfiles, seoTasks, type SeoAdmission } from '../src/index.js'

function setup() {
  const db = createSchemaFixture()
  const now = new Date().toISOString()
  db.insert(projects).values({ id: 'project', name: 'project', displayName: 'Project', canonicalDomain: 'example.com', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  const profile: SeoProfileInput = { name: 'SEO', connectionId: 'primary', capabilities: [SeoCapabilities['keyword-metrics']], targets: [], keywords: ['solar'], locationCode: 2840, languageCode: 'en', limit: 100, scope: { kind: 'project' } }
  db.insert(seoProfiles).values({ projectId: 'project', id: 'profile', revision: 1, input: profile, createdAt: now, updatedAt: now }).run()
  const admission: SeoAdmission = {
    id: 'run', projectId: 'project', profileId: 'profile', profileRevision: 1, profile, scopeSnapshot: {}, requestHash: 'intent', idempotencyKey: 'first', principalId: 'owner', accountKey: 'account', now,
    buckets: [{ scope: 'account-day:account', period: now.slice(0, 10), limit: 1000 }, { scope: 'account-month:account', period: now.slice(0, 7), limit: 1000 }, { scope: 'project-month:project', period: now.slice(0, 7), limit: 1000 }],
    tasks: [{ id: 'task', request: { capability: SeoCapabilities['keyword-metrics'], target: null, keywords: ['solar'], locationCode: 2840, languageCode: 'en', limit: 100, tag: 'task' } }],
  }
  const repo = new SeoRepository(db)
  const policy = { accountKey: 'account', maxRunCostMicros: 1000, accountDailyLimitMicros: 1000, accountMonthlyLimitMicros: 1000, projectMonthlyLimitMicros: 1000 }
  return { db, repo, admission, policy }
}

const receipt = (costMicros: number): SeoAdapterResult => ({ outcome: SeoAdapterOutcomes.completed, tasks: [{ remoteTaskId: 'upstream', statusCode: 20000, costMicros }], results: emptySeoResults(), error: null, fetchedAt: '2026-10-22T12:00:00.000Z' })
/** What the adapter returns when Google itself answered a search with an error. */
const searchEngineError = (costMicros: number): SeoAdapterResult => ({ outcome: SeoAdapterOutcomes.failed, retryable: true, tasks: [{ remoteTaskId: 'upstream', statusCode: 40101, costMicros }], results: emptySeoResults(), error: 'Some SEO provider results could not be collected.', fetchedAt: '2026-10-22T12:00:00.000Z' })
/** A market-rankings refresh of the given searches. */
function searches(admission: SeoAdmission, ...texts: string[]): SeoAdmission {
  return { ...admission, tasks: texts.map((text, index) => ({
    id: `search-${index + 1}`,
    request: { capability: SeoCapabilities['market-rankings'], target: { kind: 'domain', value: 'example.com', includeSubdomains: true }, keywords: [text], locationCode: 2840, languageCode: 'en', limit: 100, tag: `search-${index + 1}`, search: { device: 'mobile', depth: 10, locationLabel: 'United States', markets: [] } },
  })) }
}
const spent = (db: ReturnType<typeof setup>['db']) => db.select().from(seoBudgets).all().map(row => row.spentMicros)
/** The attempts that count, by the code rule and by the SQL rule, which must agree. */
function counted(db: ReturnType<typeof setup>['db']) {
  const byCode = currentSeoTasks(db.select().from(seoTasks).all()).map(task => task.id).sort()
  const bySql = db.select({ id: seoTasks.id }).from(seoTasks).where(currentSeoTaskCondition()).all().map(task => task.id).sort()
  expect(bySql).toEqual(byCode)
  return byCode
}

test('an accepted intent starts once across keys, including after public history deletion', () => {
  const { db, repo, admission } = setup()
  expect(repo.admit(admission)).toBe('run')
  const replay = { ...admission, id: 'second', idempotencyKey: 'second', tasks: [{ ...admission.tasks[0]!, id: 'second-task' }] }
  expect(repo.admit(replay)).toBe('run')
  expect(db.select().from(seoJobs).all()).toHaveLength(1)
  expect(db.select().from(seoTasks).all()).toHaveLength(1)
  // Nothing counts against a budget until the provider reports a charge.
  expect(spent(db)).toEqual([])
  db.delete(runs).where(eq(runs.id, 'run')).run()
  expect(repo.admit({ ...replay, idempotencyKey: 'third' })).toBe('run')
  expect(() => repo.admit({ ...replay, principalId: 'other' })).toThrow('different principal')
  expect(db.select().from(seoJobs).all()).toHaveLength(1)
})

test('an unreported charge counts as the rest of the refresh limit until an operator corrects it once', () => {
  const { db, repo, admission, policy } = setup()
  repo.admit(searches(admission, 'solar installer', 'home battery', 'heat pump'))
  const first = repo.claim('run', policy)!
  repo.settle(first.id, receipt(300), first.leaseOwner!, policy)
  const second = repo.claim('run', policy)!
  // The answer arrived, its price did not: the evidence stays and the remaining 700 of 1,000 counts.
  repo.settle(second.id, { ...receipt(0), tasks: [{ remoteTaskId: 'upstream', statusCode: 20000, costMicros: null }] }, second.leaseOwner!, policy)
  expect(db.select().from(seoTasks).where(eq(seoTasks.id, second.id)).get()).toMatchObject({ status: SeoRunStatuses.completed, actualMicros: null, error: expect.stringContaining('did not report what this request cost') })
  expect(spent(db)).toEqual([1000, 1000, 1000])
  // That is this refresh's limit, so the rest does not run.
  expect(repo.claim('run', policy)).toBeNull()
  expect(db.select().from(seoTasks).where(eq(seoTasks.id, 'search-3')).get()).toMatchObject({ status: SeoRunStatuses.cancelled, error: 'Not run: SEO spending reached a limit.' })
  expect(db.select().from(seoJobs).get()?.status).toBe(SeoRunStatuses.partial)

  const input = { actualCostMicros: 40, remoteTaskId: 'upstream', outcome: SeoAdapterOutcomes.failed, note: 'Provider verified the task failed' }
  repo.reconcile(second.id, input)
  repo.reconcile(second.id, input)
  expect(db.select().from(seoTasks).where(eq(seoTasks.id, second.id)).get()).toMatchObject({ status: SeoRunStatuses.failed, actualMicros: 40, reconciliation: input })
  expect(spent(db)).toEqual([340, 340, 340])
  expect(() => repo.reconcile(first.id, input)).toThrow('does not need reconciliation')
})

test('charges are recorded as reported, and a limit is passed by at most the request that reaches it', () => {
  const { db, repo, admission, policy } = setup()
  repo.admit(searches(admission, 'solar installer', 'home battery', 'heat pump'))
  repo.admit(second(admission))
  const first = repo.claim('run', policy)!
  // One paid request at a time on the account.
  expect(repo.claim('second', policy)).toBeNull()
  repo.settle(first.id, receipt(900), first.leaseOwner!, policy)
  const next = repo.claim('run', policy)!
  repo.settle(next.id, receipt(900), next.leaseOwner!, policy)
  expect(repo.claim('run', policy)).toBeNull()
  expect(db.select().from(seoTasks).where(eq(seoTasks.jobId, 'run')).all().map(task => [task.status, task.actualMicros])).toEqual([['completed', 900], ['completed', 900], ['cancelled', 0]])
  expect(spent(db)).toEqual([1800, 1800, 1800])
  // Another refresh on the account is held to the same daily, monthly and project budgets.
  expect(repo.claim('second', policy)).toBeNull()
  expect(db.select().from(seoJobs).where(eq(seoJobs.id, 'second')).get()?.status).toBe(SeoRunStatuses.failed)
})

test('a restart settles what earlier versions paused or held, without charging a known cost again', () => {
  const { db, repo, admission, policy } = setup()
  repo.admit(searches(admission, 'solar installer', 'home battery'))
  repo.admit(second(admission, 'lost'))
  repo.admit(second(admission, 'waiting'))
  const paused = SeoRunStatuses['reconciliation-required']
  // As stored before 7.205.5: a charge over its estimate, already spent, with the rest of its refresh cancelled;
  db.update(seoTasks).set({ status: paused, collectionOutcome: SeoAdapterOutcomes.completed, reservedMicros: 100, actualMicros: 150, error: 'held' }).where(eq(seoTasks.id, 'search-1')).run()
  db.update(seoTasks).set({ status: SeoRunStatuses.cancelled, actualMicros: 0 }).where(eq(seoTasks.id, 'search-2')).run()
  // a request whose answer was lost, still held; and a queued one holding its estimate.
  db.update(seoTasks).set({ status: paused, collectionOutcome: SeoAdapterOutcomes.unknown, reservedMicros: 100 }).where(eq(seoTasks.id, 'lost-task')).run()
  db.update(seoTasks).set({ reservedMicros: 100 }).where(eq(seoTasks.id, 'waiting-task')).run()
  for (const id of ['run', 'lost']) db.update(seoJobs).set({ status: paused, cancelRequested: true, error: 'held' }).where(eq(seoJobs.id, id)).run()
  for (const { scope, period } of admission.buckets) db.insert(seoBudgets).values({ scope, period, reservedMicros: 200, spentMicros: 150 }).run()

  expect(repo.recover()).toEqual(['lost-task'])
  expect(repo.recover()).toEqual([])
  expect(db.select().from(seoJobs).all().map(job => [job.id, job.status, job.error])).toEqual([['run', 'partial', null], ['lost', 'failed', null], ['waiting', 'queued', null]])
  expect(db.select().from(seoTasks).where(eq(seoTasks.id, 'search-1')).get()).toMatchObject({ status: SeoRunStatuses.completed, actualMicros: 150, error: null })
  expect(db.select().from(seoBudgets).all().map(row => [row.reservedMicros, row.spentMicros])).toEqual([[0, 250], [0, 250], [0, 250]])
  // The waiting refresh starts with no operator, against the limits alone.
  expect(repo.claim('waiting', policy)?.id).toBe('waiting-task')
})

test('a recovered task accepts its original late receipt but cannot overwrite operator settlement', () => {
  const { db, repo, admission, policy } = setup()
  repo.admit(admission)
  const task = repo.claim('run', policy)!
  db.update(seoTasks).set({ leaseUntil: '2000-01-01T00:00:00.000Z' }).where(eq(seoTasks.id, task.id)).run()
  repo.recover()
  expect(spent(db)).toEqual([1000, 1000, 1000])
  const rejected = repo.settle(task.id, receipt(70), 'different-owner')
  const accepted = repo.settle(task.id, receipt(70), task.leaseOwner!)
  const duplicate = repo.settle(task.id, receipt(70), task.leaseOwner!)
  expect(db.select().from(seoTasks).get()).toMatchObject({ status: SeoRunStatuses.completed, actualMicros: 70, receipts: receipt(70).tasks })
  expect([rejected, accepted, duplicate]).toEqual([false, true, false])
  expect(spent(db)).toEqual([70, 70, 70])

  repo.admit(second(admission))
  const next = repo.claim('second', policy)!
  db.update(seoTasks).set({ leaseUntil: '2000-01-01T00:00:00.000Z' }).where(eq(seoTasks.id, next.id)).run()
  repo.recover()
  repo.reconcile(next.id, { actualCostMicros: 40, remoteTaskId: 'upstream-2', outcome: SeoAdapterOutcomes.failed, note: 'Verified by operator' })
  expect(repo.settle(next.id, receipt(80), next.leaseOwner!)).toBe(false)
  expect(db.select().from(seoTasks).where(eq(seoTasks.id, next.id)).get()).toMatchObject({ status: SeoRunStatuses.failed, actualMicros: 40 })
  expect(spent(db)).toEqual([110, 110, 110])
})

test('a search-engine error earns one retry, run after every first attempt and never retried itself', () => {
  const { db, repo, admission, policy } = setup()
  repo.admit(searches(admission, 'solar installer', 'home battery'))
  const first = repo.claim('run', policy)!
  expect(first.id).toBe('search-1')
  repo.settle(first.id, searchEngineError(0), first.leaseOwner!, policy)
  const retry = db.select().from(seoTasks).where(eq(seoTasks.retryOf, 'search-1')).get()!
  // Same search, its own tag; the refresh keeps running.
  expect(retry).toMatchObject({ status: SeoRunStatuses.queued, request: { keywords: ['solar installer'], tag: retry.id } })
  expect(db.select().from(seoJobs).get()?.status).toBe(SeoRunStatuses.running)

  // The other first attempt still goes before the retry.
  const second = repo.claim('run', policy)!
  expect(second.id).toBe('search-2')
  repo.settle(second.id, receipt(40), second.leaseOwner!, policy)
  const again = repo.claim('run', policy)!
  expect(again.id).toBe(retry.id)
  repo.settle(again.id, searchEngineError(30), again.leaseOwner!, policy)

  expect(db.select().from(seoTasks).all()).toHaveLength(3)
  expect(counted(db)).toEqual([retry.id, 'search-2'].sort())
  expect(repo.claim('run', policy)).toBeNull()
  // The retry's outcome decides: one search ranked, one failed twice.
  expect(db.select().from(seoJobs).get()?.status).toBe(SeoRunStatuses.partial)
  expect(spent(db)).toEqual([70, 70, 70])
})

test('a successful retry completes the refresh, and none is queued once a limit is reached', () => {
  const { db, repo, admission, policy } = setup()
  repo.admit(searches(admission, 'solar installer'))
  const first = repo.claim('run', policy)!
  repo.settle(first.id, searchEngineError(0), first.leaseOwner!, policy)
  const retry = repo.claim('run', policy)!
  repo.settle(retry.id, receipt(60), retry.leaseOwner!, policy)
  expect(db.select().from(seoJobs).get()?.status).toBe(SeoRunStatuses.completed)

  const tight = { ...policy, accountDailyLimitMicros: 60 }
  const next = { ...searches(admission, 'home battery'), id: 'next', requestHash: 'intent-2', idempotencyKey: 'next' }
  next.tasks = next.tasks.map(task => ({ ...task, id: 'next-search' }))
  repo.admit(next)
  const failed = repo.claim('next', policy)!
  // 60 spent today is the whole daily limit.
  repo.settle(failed.id, searchEngineError(0), failed.leaseOwner!, tight)
  expect(db.select().from(seoTasks).where(eq(seoTasks.retryOf, 'next-search')).get()).toBeUndefined()
  expect(db.select().from(seoJobs).where(eq(seoJobs.id, 'next')).get()?.status).toBe(SeoRunStatuses.failed)
})

test('cancelling a refresh drops a queued retry and the first attempt\'s failure stands', () => {
  const { db, repo, admission, policy } = setup()
  repo.admit(searches(admission, 'solar installer'))
  const first = repo.claim('run', policy)!
  repo.settle(first.id, searchEngineError(25), first.leaseOwner!, policy)
  repo.cancel('run')
  expect(db.select({ id: seoTasks.id, status: seoTasks.status }).from(seoTasks).all()).toEqual([
    { id: 'search-1', status: SeoRunStatuses.failed },
    { id: expect.any(String), status: SeoRunStatuses.cancelled },
  ])
  expect(spent(db)).toEqual([25, 25, 25])
  // A retry that never ran replaces nothing: the first attempt's failure is what counts.
  expect(counted(db)).toEqual(['search-1'])
  // Without a policy (no runtime limits in hand) nothing is retried.
  const next = { ...searches(admission, 'home battery'), id: 'next', requestHash: 'intent-2', idempotencyKey: 'next' }
  next.tasks = next.tasks.map(task => ({ ...task, id: 'next-search' }))
  repo.admit(next)
  const failed = repo.claim('next', policy)!
  repo.settle(failed.id, searchEngineError(0), failed.leaseOwner!)
  expect(db.select().from(seoTasks).where(eq(seoTasks.retryOf, 'next-search')).get()).toBeUndefined()
})

/** The error `admit` throws, for asserting its code, cause and next step. */
function refusal(run: () => unknown): { code?: string; message: string; details?: Record<string, unknown> } {
  try {
    run()
  } catch (error) {
    return error as { code?: string; message: string; details?: Record<string, unknown> }
  }
  throw new Error('expected admit to refuse')
}
/** A second refresh of the same profile, with its own identity. */
const second = (admission: SeoAdmission, id = 'second'): SeoAdmission => ({ ...admission, id, requestHash: `intent-${id}`, idempotencyKey: id, tasks: admission.tasks.map(task => ({ ...task, id: `${id}-task` })) })

test('a spent budget is refused by name, with its reset and next step, for each bucket in order', () => {
  const { db, repo, admission } = setup()
  const day = admission.buckets[0]!.period
  for (const { scope, period } of admission.buckets) db.insert(seoBudgets).values({ scope, period, spentMicros: 100 }).run()
  const limited = (index: number, limit: number) => ({ ...admission, buckets: admission.buckets.map((bucket, at) => at === index ? { ...bucket, limit } : bucket) })
  const nextDay = new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString()
  expect(refusal(() => repo.admit(limited(0, 100)))).toMatchObject({
    code: 'VALIDATION_ERROR',
    message: expect.stringMatching(/^SEO refreshes have used up the SEO funding account's daily budget, /),
    details: { reason: 'seo-budget-exhausted', limit: 'account-day', period: day, resetsAt: nextDay },
  })
  expect(refusal(() => repo.admit(limited(2, 100)))).toMatchObject({ details: { reason: 'seo-budget-exhausted', limit: 'project-month' } })
  expect(db.select().from(seoJobs).all()).toEqual([])
  // Anything left is enough to start.
  expect(repo.admit(limited(0, 101))).toBe('run')
})
