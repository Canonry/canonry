import { and, eq, inArray } from 'drizzle-orm'
import { OutcomeReasonCodes, SeoAdapterOutcomes, SeoProviders, SeoRunStatuses, type OutcomeReasonCode, type SeoAdapter, type SeoAdapterRequest, type SeoAdapterResult } from '@canonry/canonry-contracts'
import type { SeoInstallConfig } from '@canonry/canonry-config'
import { createCloroSeoAdapter } from '@canonry/canonry-integration-cloro'
import { createDataForSeoAdapter } from '@canonry/canonry-integration-dataforseo'
import { SeoRepository, emptySeoResults, seoJobs, seoTasks, type DatabaseClient } from '@canonry/canonry-db'
import { createLogger } from './logger.js'
import { trackFeatureCompleted } from './outcome-telemetry.js'
import { claimSeoOutcome, readSeoOutcome, type SeoRoutesOptions } from '@canonry/canonry-api-routes'

type RuntimeSnapshot = ReturnType<NonNullable<SeoRoutesOptions['getSeoRuntime']>>
interface PendingSettlement {
  jobId: string
  owner: string
  result: SeoAdapterResult
  settled: boolean
  heartbeat: ReturnType<typeof setInterval>
}

/** How long one adapter request may run when the adapter sets no limit of its own. */
const DEFAULT_REQUEST_TIMEOUT_MS = 90_000

/** The task ID is what an operator needs to look the charge up and correct the totals. */
function warnUnreportedCharge(taskId: string): void {
  createLogger('SeoRuntime').warn('seo.charge.unreported', { taskId, message: 'The SEO provider did not report what a request cost. It counted as the rest of its refresh spending limit.' })
}

/** One bounded dispatch loop; every claim is persisted before a paid POST. */
export class SeoRuntime {
  private started = false
  private timer: ReturnType<typeof setInterval> | null = null
  private running: Promise<void> | null = null
  private activeRequest: AbortController | null = null
  private readonly pending = new Map<string, PendingSettlement>()
  private readonly observedJobs = new Set<string>()
  private readonly reportedJobs = new Set<string>()
  private readonly cancelReasons = new Map<string, OutcomeReasonCode>()
  private cached: { fingerprint: string; runtime: RuntimeSnapshot } | null = null
  private configUnavailable = false
  private readonly repository: SeoRepository
  constructor(
    private readonly db: DatabaseClient,
    private readonly config: () => SeoInstallConfig | undefined,
    private readonly fingerprint?: () => string,
  ) {
    this.repository = new SeoRepository(db)
  }
  readonly getRuntime: NonNullable<SeoRoutesOptions['getSeoRuntime']> = () => {
    try {
      const fingerprint = this.fingerprint?.()
      if (!this.configUnavailable && fingerprint !== undefined && this.cached?.fingerprint === fingerprint) return this.cached.runtime
      const config = this.config()
      if (fingerprint !== undefined && this.fingerprint?.() !== fingerprint) throw new Error('SEO configuration changed during reload.')
      const runtime: RuntimeSnapshot = config?.enabled ? {
        policy: config.policy,
        connections: Object.entries(config.connections).filter(([, value]) => value.enabled).map(([id, value]) => {
          switch (value.provider) {
            case SeoProviders.dataforseo: return { id, label: value.label, adapter: createDataForSeoAdapter(value) }
            case SeoProviders.cloro: return { id, label: value.label, adapter: createCloroSeoAdapter(value) }
          }
        }),
      } : null
      this.configUnavailable = false
      this.cached = fingerprint === undefined ? null : { fingerprint, runtime }
      return runtime
    } catch {
      // A missing or partially written file is not an instruction to cancel accepted work.
      this.configUnavailable = true
      return null
    }
  }
  start(): void {
    if (this.started) return
    this.started = true
    for (const [id, entry] of this.pending) {
      clearInterval(entry.heartbeat)
      entry.heartbeat = this.heartbeat(id, entry.owner)
    }
    this.timer = setInterval(() => this.wake(), 5000)
    this.timer.unref()
    this.wake()
  }
  wake(): void {
    if (!this.started || this.running) return
    this.running = Promise.resolve().then(async () => {
      const activeBeforeRecovery = this.db.select({ id: seoJobs.id, cancelRequested: seoJobs.cancelRequested }).from(seoJobs)
        .where(inArray(seoJobs.status, [SeoRunStatuses.queued, SeoRunStatuses.running])).all()
      for (const job of activeBeforeRecovery) this.observedJobs.add(job.id)
      for (const entry of this.pending.values()) this.observedJobs.add(entry.jobId)
      // A known response must reach storage before stale-lease recovery considers its task.
      if (!this.flushSettlements()) return
      this.repository.recover().forEach(warnUnreportedCharge)
      for (const job of activeBeforeRecovery) {
        const after = this.db.select({ status: seoJobs.status, cancelRequested: seoJobs.cancelRequested }).from(seoJobs).where(eq(seoJobs.id, job.id)).get()
        if (after?.cancelRequested && !job.cancelRequested
          && (after.status === SeoRunStatuses.cancelled || after.status === SeoRunStatuses.partial)) {
          this.cancelReasons.set(job.id, OutcomeReasonCodes.SERVER_RESTARTED)
        }
        this.reportFinishedJob(job.id)
      }
      await this.drain()
    }).catch(() => { createLogger('SeoRuntime').error('seo.dispatch.failed', { message: 'SEO dispatch paused; durable receipts remain available.' }) }).finally(() => { this.running = null })
  }
  async stop(): Promise<void> {
    this.started = false
    if (this.timer) clearInterval(this.timer)
    this.activeRequest?.abort()
    await this.running
    this.flushSettlements()
    for (const entry of this.pending.values()) clearInterval(entry.heartbeat)
    if (this.pending.size) createLogger('SeoRuntime').error('seo.shutdown.unpersisted', { message: 'SEO provider receipts could not be saved before shutdown. After a restart their charges count as the rest of each refresh spending limit.' })
  }
  private heartbeat(taskId: string, owner: string): ReturnType<typeof setInterval> {
    const timer = setInterval(() => {
      try { this.repository.renew(taskId, owner) } catch { createLogger('SeoRuntime').error('seo.lease.failed', { message: 'SEO task lease could not be renewed.' }) }
    }, 30_000)
    timer.unref()
    return timer
  }
  private reportFinishedJob(jobId: string): void {
    if (!this.observedJobs.has(jobId) || this.reportedJobs.has(jobId)) return
    try {
      const reasonOverride = this.cancelReasons.get(jobId)
      const outcome = readSeoOutcome(this.db, jobId, reasonOverride ? { reasonOverride } : {})
      if (!outcome) return
      this.reportedJobs.add(jobId)
      this.cancelReasons.delete(jobId)
      if (!claimSeoOutcome(jobId)) return
      trackFeatureCompleted(outcome)
    } catch {
      // Telemetry is best effort and never changes durable dispatch.
    }
  }
  private flushSettlements(): boolean {
    for (const [id, entry] of this.pending) {
      try {
        if (!entry.settled) {
          // The host's current limits bound the one retry a search-engine error earns; without them none is queued.
          if (!this.repository.settle(id, entry.result, entry.owner, this.getRuntime()?.policy)) {
            createLogger('SeoRuntime').error('seo.receipt.superseded', { message: 'SEO receipt could not replace an already settled or differently owned task.' })
            clearInterval(entry.heartbeat)
            this.pending.delete(id)
            continue
          }
          entry.settled = true
        }
        this.reportFinishedJob(entry.jobId)
        const stored = this.db.select({ actualMicros: seoTasks.actualMicros }).from(seoTasks).where(eq(seoTasks.id, id)).get()
        if (stored?.actualMicros === null) warnUnreportedCharge(id)
        clearInterval(entry.heartbeat)
        this.pending.delete(id)
      } catch {
        // Keep the exact financial receipt and evidence; retry storage, never the paid call.
        createLogger('SeoRuntime').error('seo.receipt.persistence-failed', { message: 'SEO receipt persistence will be retried. Further dispatch is paused.' })
        return false
      }
    }
    return true
  }
  private async execute(adapter: SeoAdapter, request: SeoAdapterRequest): Promise<SeoAdapterResult> {
    const controller = new AbortController()
    this.activeRequest = controller
    // A timer that aborts the same controller as shutdown does. Each adapter can set its own limit.
    const deadline = setTimeout(() => controller.abort(), adapter.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS)
    deadline.unref?.()
    const signal = controller.signal
    const unknown = (): SeoAdapterResult => ({ outcome: SeoAdapterOutcomes.unknown, tasks: [], results: emptySeoResults(), error: null, fetchedAt: new Date().toISOString() })
    let timeout: ReturnType<typeof setTimeout> | undefined
    let onAbort: () => void = () => {}
    const aborted = new Promise<SeoAdapterResult>(resolve => {
      // Give a compliant adapter time to return a known rejection receipt when aborted
      // during backoff. A transport that ignores abort cannot hold shutdown indefinitely.
      onAbort = () => { timeout = setTimeout(() => resolve(unknown()), 500) }
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try { return await Promise.race([adapter.execute(request, { signal }), aborted]) }
    catch { return unknown() }
    finally {
      clearTimeout(deadline)
      signal.removeEventListener('abort', onAbort)
      if (timeout) clearTimeout(timeout)
      this.activeRequest = null
    }
  }
  private async drain(): Promise<void> {
    while (this.started) {
      const jobs = this.db.select().from(seoJobs).where(inArray(seoJobs.status, [SeoRunStatuses.queued, SeoRunStatuses.running])).all()
      let progressed = false
      for (const snapshot of jobs) {
        // Re-read: another request may have cancelled this job while a prior job awaited its provider.
        const job = this.db.select().from(seoJobs).where(eq(seoJobs.id, snapshot.id)).get()
        if (!job || (job.status !== SeoRunStatuses.queued && job.status !== SeoRunStatuses.running)) continue
        this.observedJobs.add(job.id)
        if (!this.started) return
        const runtime = this.getRuntime()
        if (!runtime && this.configUnavailable) return
        const connection = runtime?.connections.find(connection => connection.id === job.connectionId && connection.adapter.accountKey === job.accountKey)
        if (job.cancelRequested) {
          this.repository.cancel(job.id)
          this.reportFinishedJob(job.id)
          continue
        }
        if (!runtime || !connection) {
          this.cancelReasons.set(job.id, OutcomeReasonCodes.NOT_CONNECTED)
          this.repository.cancel(job.id)
          this.reportFinishedJob(job.id)
          continue
        }
        if (!job.projectId || !job.runId) {
          this.cancelReasons.set(job.id, OutcomeReasonCodes.VALIDATION)
          this.repository.cancel(job.id)
          this.reportFinishedJob(job.id)
          continue
        }
        // A queued request an upgrade no longer accepts must not reach the provider.
        const queued = this.db.select().from(seoTasks).where(and(eq(seoTasks.jobId, job.id), eq(seoTasks.status, SeoRunStatuses.queued))).all()
        let requestsValid = true
        try { queued.forEach(task => connection.adapter.validate(task.request)) } catch { requestsValid = false }
        if (!requestsValid) {
          this.cancelReasons.set(job.id, OutcomeReasonCodes.VALIDATION)
          this.repository.cancel(job.id)
          this.reportFinishedJob(job.id)
          continue
        }
        const task = this.repository.claim(job.id, { ...runtime.policy, accountKey: connection.adapter.accountKey })
        if (!task) {
          const after = this.db.select({ status: seoJobs.status, cancelRequested: seoJobs.cancelRequested }).from(seoJobs).where(eq(seoJobs.id, job.id)).get()
          // claim() cancels internally when spending has reached a limit; partial jobs included.
          if (after?.cancelRequested && !job.cancelRequested) this.cancelReasons.set(job.id, OutcomeReasonCodes.QUOTA_EXCEEDED)
          this.reportFinishedJob(job.id)
          continue
        }
        progressed = true
        const owner = task.leaseOwner!
        const heartbeat = this.heartbeat(task.id, owner)
        const result = await this.execute(connection.adapter, task.request)
        this.pending.set(task.id, { jobId: job.id, owner, result, settled: false, heartbeat })
        if (!this.flushSettlements()) return
      }
      if (!progressed) return
    }
  }
}
