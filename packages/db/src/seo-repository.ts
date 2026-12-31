import crypto from 'node:crypto'
import { and, asc, eq, inArray, ne, or, sql } from 'drizzle-orm'
import { RunKinds, RunStatuses, RunTriggers, SeoAdapterOutcomes, SeoRunStatuses, seoBudgetExhausted, validationError, type RunTrigger, type SeoAdapterResult, type SeoProfileInput, type SeoRunStatus, emptySeoResults } from '@canonry/canonry-contracts'
import type { DatabaseClient } from './client.js'
import { measurementPlans, runs } from './schema.js'
import { seoBudgets, seoJobs, seoProfiles, seoTasks, type SeoBudgetBucket } from './seo-schema.js'

export { emptySeoResults } from '@canonry/canonry-contracts'
export type SeoJobRow = typeof seoJobs.$inferSelect
export type SeoTaskRow = typeof seoTasks.$inferSelect
/** Versions before 7.205.5 could also leave a refresh waiting for an operator. */
type CurrentSeoStatus = Exclude<SeoRunStatus, 'reconciliation-required'>
export interface SeoDispatchPolicy {
  accountKey: string
  maxRunCostMicros: number
  accountDailyLimitMicros: number
  accountMonthlyLimitMicros: number
  projectMonthlyLimitMicros: number
}
/** The limits a retry is held to: the dispatch policy without the account it already belongs to. */
export type SeoRetryPolicy = Omit<SeoDispatchPolicy, 'accountKey'>
type SeoTransaction = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0]

function countsSeoTask(status: SeoRunStatus, retry: boolean, replaced: boolean): boolean {
  return retry ? status !== SeoRunStatuses.cancelled : !replaced
}

function eligibleForSeoRetry(status: SeoRunStatus, retryable: boolean, cancelled: boolean, retry: boolean): boolean {
  return status === SeoRunStatuses.failed && retryable && !cancelled && !retry
}

/**
 * A refresh's tasks as they stand. A retry replaces the first attempt it repeats, so each search
 * counts once; a retry that never ran (cancelled) leaves the first attempt standing.
 * `currentSeoTaskCondition` is the same rule for SQL aggregates: change both together.
 */
export function currentSeoTasks<T extends Pick<SeoTaskRow, 'id' | 'status' | 'retryOf'>>(tasks: readonly T[]): T[] {
  const replaced = new Set<string>()
  for (const task of tasks) {
    if (task.retryOf && countsSeoTask(task.status, true, false)) replaced.add(task.retryOf)
  }
  return tasks.filter(task => countsSeoTask(task.status, Boolean(task.retryOf), replaced.has(task.id)))
}

/** `currentSeoTasks` as a condition on `seo_tasks`, for reads that count tasks in SQL. */
export function currentSeoTaskCondition() {
  return sql`(${seoTasks.retryOf} IS NULL OR ${seoTasks.status} <> ${SeoRunStatuses.cancelled}) AND NOT EXISTS (SELECT 1 FROM seo_tasks AS retry WHERE retry.retry_of = ${seoTasks.id} AND retry.status <> ${SeoRunStatuses.cancelled})`
}

/** The policy limit of each budget bucket a job spends from. */
function bucketLimits(job: SeoJobRow, policy: SeoRetryPolicy): Map<string, number> {
  return new Map([
    [`account-day:${job.accountKey}`, policy.accountDailyLimitMicros],
    [`account-month:${job.accountKey}`, policy.accountMonthlyLimitMicros],
    [`project-month:${job.projectKey}`, policy.projectMonthlyLimitMicros],
  ])
}

/** What one attempt counts for: its reported charge, or the allowance it had when the charge is unknown. */
function seoRunCost(sum: number, task: { actualMicros: number | null; reservedMicros: number }): number {
  return sum + (task.actualMicros ?? task.reservedMicros)
}

/**
 * Whether another paid request may start. Its price is known only afterwards, so a limit can be passed
 * by the one request that reaches it, and never by a second: an account runs one request at a time.
 */
function seoSpendingAllows(spent: number, limit: number): boolean {
  return spent < limit
}

function bucketHasRoom(tx: SeoTransaction, { scope, period, limit }: SeoBudgetBucket): boolean {
  const current = tx.select({ spentMicros: seoBudgets.spentMicros }).from(seoBudgets)
    .where(and(eq(seoBudgets.scope, scope), eq(seoBudgets.period, period))).get()
  return seoSpendingAllows(current?.spentMicros ?? 0, limit)
}

/** Add to, or correct, what a job's budgets have spent. */
function postSpending(tx: SeoTransaction, job: SeoJobRow, micros: number): void {
  for (const bucket of job.buckets) {
    tx.insert(seoBudgets).values({ scope: bucket.scope, period: bucket.period }).onConflictDoNothing().run()
    tx.update(seoBudgets).set({ spentMicros: sql`${seoBudgets.spentMicros} + ${micros}` }).where(and(eq(seoBudgets.scope, bucket.scope), eq(seoBudgets.period, bucket.period))).run()
  }
}

/** Recovery ends a lost task as failed but keeps its lease, so the owner's late answer can still replace that. */
function acceptsSeoReceipt(status: SeoRunStatus, leaseOwner: string | null, owner: string, reconciled: boolean): boolean {
  return !reconciled && leaseOwner === owner && (status === SeoRunStatuses.running || status === SeoRunStatuses.failed)
}

/** An unknown outcome collected nothing it can prove. */
function seoTaskStatus(collected: SeoAdapterResult['outcome'] | null): SeoRunStatus {
  if (collected === SeoAdapterOutcomes.completed) return SeoRunStatuses.completed
  if (collected === SeoAdapterOutcomes.partial) return SeoRunStatuses.partial
  return SeoRunStatuses.failed
}

const UNREPORTED_CHARGE = 'The SEO provider did not report what this request cost. It counted as the rest of this refresh\'s spending limit.'

function seoJobStatus(input: {
  pending: boolean; allComplete: boolean; hasResults: boolean; cancelRequested: boolean
}): CurrentSeoStatus {
  if (input.pending) return SeoRunStatuses.running
  if (input.allComplete) return SeoRunStatuses.completed
  if (input.hasResults) return SeoRunStatuses.partial
  return input.cancelRequested ? SeoRunStatuses.cancelled : SeoRunStatuses.failed
}

export interface SeoAdmission {
  id: string; projectId: string; profileId: string; profileRevision: number; profile: SeoProfileInput
  scopeSnapshot: Record<string, unknown>; requestHash: string; idempotencyKey: string; principalId: string
  accountKey: string; buckets: SeoBudgetBucket[]; tasks: Array<Pick<SeoTaskRow, 'id' | 'request'>>
  now: string
  /** Who started the refresh: a person or key (manual, the default) or a schedule. */
  trigger?: RunTrigger
}

/** Durable admission and settlement; all amounts are private integer microUSD. */
export class SeoRepository {
  constructor(private readonly db: DatabaseClient) {}

  admit(input: SeoAdmission, audit?: (tx: Parameters<Parameters<DatabaseClient['transaction']>[0]>[0]) => void): string {
    return this.db.transaction(tx => {
      const existing = tx.select().from(seoJobs).where(and(eq(seoJobs.projectKey, input.projectId), eq(seoJobs.idempotencyKey, input.idempotencyKey))).get()
      if (existing) {
        if (existing.requestHash !== input.requestHash || existing.principalId !== input.principalId) throw validationError('This idempotency key belongs to a different SEO refresh.')
        return existing.id
      }
      const acceptedIntent = tx.select().from(seoJobs).where(and(eq(seoJobs.projectKey, input.projectId), eq(seoJobs.requestHash, input.requestHash))).get()
      if (acceptedIntent) {
        if (acceptedIntent.principalId !== input.principalId) throw validationError('This SEO refresh intent belongs to a different principal.')
        return acceptedIntent.id
      }
      const profile = tx.select().from(seoProfiles).where(and(eq(seoProfiles.projectId, input.projectId), eq(seoProfiles.id, input.profileId))).get()
      if (!profile || profile.revision !== input.profileRevision) throw validationError('The SEO profile changed. Create a new refresh intent.')
      const activePlan = tx.select().from(measurementPlans).where(eq(measurementPlans.projectId, input.projectId)).get()
      if ((activePlan?.activeVersionId ?? null) !== (input.scopeSnapshot.planVersionId ?? null)) throw validationError('The measurement plan changed. Create a new refresh intent.')
      for (const bucket of input.buckets) {
        if (!bucketHasRoom(tx, bucket)) throw seoBudgetExhausted(bucket)
      }
      tx.insert(runs).values({ id: input.id, projectId: input.projectId, kind: RunKinds['seo-sync'], status: RunStatuses.queued, trigger: input.trigger ?? RunTriggers.manual, createdAt: input.now }).run()
      tx.insert(seoJobs).values({ id: input.id, projectId: input.projectId, projectKey: input.projectId, runId: input.id, profileId: input.profileId, profileRevision: input.profileRevision, profile: input.profile, scopeSnapshot: input.scopeSnapshot, requestHash: input.requestHash, idempotencyKey: input.idempotencyKey, principalId: input.principalId, connectionId: input.profile.connectionId, accountKey: input.accountKey, buckets: input.buckets, status: SeoRunStatuses.queued, createdAt: input.now }).run()
      for (const task of input.tasks) tx.insert(seoTasks).values({ ...task, jobId: input.id, status: SeoRunStatuses.queued, reservedMicros: 0, catalogRevision: '', results: emptySeoResults() }).run()
      audit?.(tx)
      return input.id
    }, { behavior: 'immediate' })
  }

  claim(jobId: string, policy: SeoDispatchPolicy): SeoTaskRow | null {
    return this.db.transaction(tx => {
      const job = tx.select().from(seoJobs).where(eq(seoJobs.id, jobId)).get()
      if (!job || !job.projectId || !job.runId || job.cancelRequested) return null
      if (policy.accountKey !== job.accountKey) { this.cancel(jobId); return null }
      if (tx.select({ id: seoTasks.id }).from(seoTasks).innerJoin(seoJobs, eq(seoTasks.jobId, seoJobs.id)).where(and(eq(seoJobs.accountKey, job.accountKey), eq(seoTasks.status, SeoRunStatuses.running))).get()) return null
      const allTasks = tx.select().from(seoTasks).where(eq(seoTasks.jobId, jobId)).orderBy(asc(seoTasks.id)).all()
      // Every first attempt goes before any retry, so retries run at the end of the refresh.
      const task = allTasks.find(row => row.status === SeoRunStatuses.queued && !row.retryOf) ?? allTasks.find(row => row.status === SeoRunStatuses.queued)
      if (!task) return null
      const now = new Date().toISOString()
      const limits = bucketLimits(job, policy)
      const buckets = job.buckets.map(bucket => ({ ...bucket, limit: limits.get(bucket.scope) ?? 0, period: now.slice(0, bucket.scope.startsWith('account-day:') ? 10 : 7) }))
      const runCost = allTasks.filter(row => row.status !== SeoRunStatuses.queued).reduce(seoRunCost, 0)
      if (!seoSpendingAllows(runCost, policy.maxRunCostMicros) || !buckets.every(bucket => bucketHasRoom(tx, bucket))) {
        this.cancel(jobId, 'Not run: SEO spending reached a limit.')
        return null
      }
      tx.update(seoJobs).set({ buckets }).where(eq(seoJobs.id, jobId)).run()
      // What this request counts for if its charge is never reported: the rest of the refresh's limit.
      const reservedMicros = policy.maxRunCostMicros - runCost
      const leaseOwner = crypto.randomUUID()
      const leaseUntil = new Date(Date.now() + 120_000).toISOString()
      tx.update(seoTasks).set({ status: SeoRunStatuses.running, startedAt: now, leaseOwner, leaseUntil, reservedMicros }).where(eq(seoTasks.id, task.id)).run()
      tx.update(seoJobs).set({ status: SeoRunStatuses.running, startedAt: job.startedAt ?? now }).where(eq(seoJobs.id, jobId)).run()
      tx.update(runs).set({ status: RunStatuses.running, startedAt: job.startedAt ?? now }).where(eq(runs.id, job.runId)).run()
      return { ...task, status: SeoRunStatuses.running, startedAt: now, leaseOwner, leaseUntil, reservedMicros }
    }, { behavior: 'immediate' })
  }

  renew(taskId: string, owner: string): void {
    this.db.update(seoTasks).set({ leaseUntil: new Date(Date.now() + 120_000).toISOString() }).where(and(eq(seoTasks.id, taskId), eq(seoTasks.leaseOwner, owner), eq(seoTasks.status, SeoRunStatuses.running))).run()
  }

  /**
   * Store a task's outcome. With `retryPolicy`, a search the adapter marks `retryable` gets one
   * more attempt, queued in the same transaction (see `queueRetry`).
   */
  settle(taskId: string, result: SeoAdapterResult, owner: string, retryPolicy?: SeoRetryPolicy): boolean {
    return this.db.transaction(tx => {
      const task = tx.select().from(seoTasks).where(eq(seoTasks.id, taskId)).get()
      if (!task || !acceptsSeoReceipt(task.status, task.leaseOwner, owner, Boolean(task.reconciliation))) return false
      const job = tx.select().from(seoJobs).where(eq(seoJobs.id, task.jobId)).get()!
      const costs = result.tasks.map(receipt => receipt.costMicros)
      const known = result.outcome !== SeoAdapterOutcomes.unknown && costs.length > 0 && costs.every(cost => cost !== null && Number.isSafeInteger(cost) && cost >= 0)
      const total = known ? costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0) : null
      const actual = Number.isSafeInteger(total) ? total : null
      // A task recovery already ended has its allowance in the budgets; the late receipt corrects it.
      postSpending(tx, job, (actual ?? task.reservedMicros) - (task.status === SeoRunStatuses.running ? 0 : task.reservedMicros))
      const status = seoTaskStatus(result.outcome)
      const error = actual === null ? UNREPORTED_CHARGE : status === SeoRunStatuses.failed ? 'The SEO provider could not complete this task.' : null
      tx.update(seoTasks).set({ status, collectionOutcome: result.outcome, actualMicros: actual, receipts: result.tasks, results: result.results, error, leaseOwner: null, leaseUntil: null, finishedAt: new Date().toISOString() }).where(eq(seoTasks.id, taskId)).run()
      if (retryPolicy && eligibleForSeoRetry(status, result.retryable === true, job.cancelRequested, Boolean(task.retryOf))) {
        this.queueRetry(tx, task, job, retryPolicy)
      }
      this.finish(job.id)
      return true
    }, { behavior: 'immediate' })
  }

  /**
   * Queue the one retry a search gets after a search-engine error. Claims take it after every first attempt, so it runs
   * at the end of the refresh. A retry is never retried, a cancelled refresh gets none, and none is
   * queued once spending has reached a limit, leaving the search failed.
   */
  private queueRetry(tx: SeoTransaction, task: SeoTaskRow, job: SeoJobRow, policy: SeoRetryPolicy): void {
    if (tx.select({ id: seoTasks.id }).from(seoTasks).where(eq(seoTasks.retryOf, task.id)).get()) return
    // The run's limit counts every paid attempt, this task's settled cost included.
    const runCost = tx.select({ actualMicros: seoTasks.actualMicros, reservedMicros: seoTasks.reservedMicros }).from(seoTasks)
      .where(and(eq(seoTasks.jobId, job.id), ne(seoTasks.status, SeoRunStatuses.queued))).all().reduce(seoRunCost, 0)
    const limits = bucketLimits(job, policy)
    if (!seoSpendingAllows(runCost, policy.maxRunCostMicros) || !job.buckets.every(bucket => bucketHasRoom(tx, { ...bucket, limit: limits.get(bucket.scope) ?? 0 }))) return
    const id = crypto.randomUUID()
    tx.insert(seoTasks).values({ id, jobId: job.id, request: { ...task.request, tag: id }, status: SeoRunStatuses.queued, reservedMicros: 0, catalogRevision: '', results: emptySeoResults(), retryOf: task.id }).run()
  }

  /** Stop what has not been sent. `reason` is stored on each search that did not run. */
  cancel(jobId: string, reason: string | null = null): boolean {
    return this.db.transaction(tx => {
      const job = tx.select().from(seoJobs).where(eq(seoJobs.id, jobId)).get()
      if (!job || (job.status !== SeoRunStatuses.queued && job.status !== SeoRunStatuses.running)) return false
      tx.update(seoJobs).set({ cancelRequested: true }).where(eq(seoJobs.id, jobId)).run()
      tx.update(seoTasks).set({ status: SeoRunStatuses.cancelled, actualMicros: 0, error: reason, finishedAt: new Date().toISOString() })
        .where(and(eq(seoTasks.jobId, jobId), eq(seoTasks.status, SeoRunStatuses.queued))).run()
      // In-flight calls settle normally; cancellation never pretends they were free.
      this.finish(jobId)
      return !job.cancelRequested
    }, { behavior: 'immediate' })
  }

  /** Optional: replace the allowance an unreported charge counted for with the cost the provider's records show. */
  reconcile(taskId: string, input: { actualCostMicros: number; remoteTaskId: string; outcome: 'completed' | 'failed'; note: string }): void {
    this.db.transaction(tx => {
      const task = tx.select().from(seoTasks).where(eq(seoTasks.id, taskId)).get()
      if (!task) throw validationError('SEO task does not exist.')
      if (task.reconciliation) {
        if (JSON.stringify(task.reconciliation) !== JSON.stringify(input)) throw validationError('This SEO task already has a different reconciliation receipt.')
        return
      }
      if (task.actualMicros !== null || task.finishedAt === null) throw validationError('This SEO task does not need reconciliation.')
      const knownRemote = task.receipts.find(receipt => receipt.remoteTaskId)?.remoteTaskId
      if (knownRemote && knownRemote !== input.remoteTaskId) throw validationError('Reconciliation must identify the recorded upstream task.')
      const job = tx.select().from(seoJobs).where(eq(seoJobs.id, task.jobId)).get()!
      postSpending(tx, job, input.actualCostMicros - task.reservedMicros)
      const status = input.outcome === SeoAdapterOutcomes.failed ? SeoRunStatuses.failed : seoTaskStatus(task.collectionOutcome)
      const error = input.outcome === SeoAdapterOutcomes.failed ? 'The upstream task was reconciled as failed.' : status === SeoRunStatuses.failed ? 'Upstream billing was reconciled, but results were not collected.' : null
      tx.update(seoTasks).set({ status, actualMicros: input.actualCostMicros, reconciliation: input, error }).where(eq(seoTasks.id, taskId)).run()
      this.finish(job.id)
    }, { behavior: 'immediate' })
  }

  /**
   * Settle requests whose answer was lost, and refreshes that versions before 7.205.5 paused over a charge.
   * Returns the tasks whose charge was never reported.
   */
  recover(): string[] {
    return this.db.transaction(tx => {
      const lost = tx.select().from(seoTasks).where(or(
        eq(seoTasks.status, SeoRunStatuses['reconciliation-required']),
        and(eq(seoTasks.status, SeoRunStatuses.running), sql`(${seoTasks.leaseUntil} IS NULL OR ${seoTasks.leaseUntil} <= ${new Date().toISOString()})`),
      )).all()
      for (const task of lost) {
        const job = tx.select().from(seoJobs).where(eq(seoJobs.id, task.jobId)).get()!
        // A paused task with a known charge is already in the budgets.
        if (task.actualMicros === null) postSpending(tx, job, task.reservedMicros)
        const status = seoTaskStatus(task.collectionOutcome)
        const error = task.actualMicros === null ? UNREPORTED_CHARGE : status === SeoRunStatuses.failed ? 'The SEO provider could not complete this task.' : null
        tx.update(seoTasks).set({ status, error, finishedAt: task.finishedAt ?? new Date().toISOString() }).where(eq(seoTasks.id, task.id)).run()
        this.cancel(job.id)
        this.finish(job.id)
      }
      // Those versions also held an estimate for each queued request. Only real charges count now.
      tx.update(seoTasks).set({ reservedMicros: 0 }).where(and(eq(seoTasks.status, SeoRunStatuses.queued), ne(seoTasks.reservedMicros, 0))).run()
      tx.update(seoBudgets).set({ reservedMicros: 0 }).where(ne(seoBudgets.reservedMicros, 0)).run()
      for (const job of tx.select().from(seoJobs).where(and(inArray(seoJobs.status, [SeoRunStatuses.queued, SeoRunStatuses.running]), sql`(${seoJobs.projectId} IS NULL OR ${seoJobs.runId} IS NULL)`)).all()) this.cancel(job.id)
      return lost.filter(task => task.actualMicros === null).map(task => task.id)
    }, { behavior: 'immediate' })
  }

  private finish(jobId: string): void {
    const job = this.db.select().from(seoJobs).where(eq(seoJobs.id, jobId)).get()!
    // A queued retry keeps the refresh running; its outcome, not the first attempt's, decides the status.
    const tasks = currentSeoTasks(this.db.select().from(seoTasks).where(eq(seoTasks.jobId, jobId)).all())
    const pending = tasks.some(task => task.status === SeoRunStatuses.queued || task.status === SeoRunStatuses.running)
    const completed = tasks.some(task => task.status === SeoRunStatuses.completed || task.status === SeoRunStatuses.partial)
    const status = seoJobStatus({
      pending, hasResults: completed,
      // A search that failed, or a limit that stopped the rest (its reason is stored), is not a person's cancellation.
      cancelRequested: job.cancelRequested && !tasks.some(task => task.status === SeoRunStatuses.failed || (task.status === SeoRunStatuses.cancelled && task.error !== null)),
      allComplete: tasks.every(task => task.status === SeoRunStatuses.completed),
    })
    const finishedAt = pending ? null : job.finishedAt ?? new Date().toISOString()
    this.db.update(seoJobs).set({ status, finishedAt, error: null }).where(eq(seoJobs.id, jobId)).run()
    if (job.runId) this.db.update(runs).set({ status, finishedAt, error: null }).where(eq(runs.id, job.runId)).run()
  }
}
