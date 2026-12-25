import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { and, desc, eq, getViewSelectedFields, gte, inArray, isNotNull, isNull, lte, ne, notInArray, or, type SQL } from 'drizzle-orm'
import { conflict, describeError, isRefreshKind, isScheduleEnabled, refreshKinds, serializeRunError, RunStatuses, RunTriggers, SchedulableRunKinds, type RefreshKind, type RunKind, type SchedulableRunKind } from '@canonry/canonry-contracts'
import { allSchedules, carryScheduledRefreshes, projects, runs, scheduledRefreshes as receipts, schedules, scheduleTableForKind, type DatabaseClient } from '@canonry/canonry-db'
import { bingAccountFor } from './bing-config.js'
import { deferUntilBingLaneIdle } from './bing-job-lane.js'
import type { CanonryConfig } from './config.js'
import { credentialGateKey } from './inspect-rate-gate.js'
import { syncRunInState } from './sync-claim.js'
import { createLogger } from './logger.js'

const log = createLogger('ScheduledRefresh')
type Receipt = typeof receipts.$inferSelect
type Reader = Pick<DatabaseClient, 'select'>
export type RefreshRevision = (projectId: string, kind: RefreshKind, domain: string) => string

function activeRun(db: Reader, projectId: string, kind: RefreshKind): string | undefined {
  return db.select({ id: runs.id }).from(runs).where(and(
    eq(runs.projectId, projectId), eq(runs.kind, kind),
    inArray(runs.status, [RunStatuses.queued, RunStatuses.running]),
  )).get()?.id
}

/** A scheduled sync of the same kind that succeeded after the refresh fell due
 * already fetched what the refresh would: scheduled syncs read the full scope.
 * A manual sync may have read less (a shorter window, one component, provider
 * or location), and a failed or cancelled one read nothing, so the refresh
 * still runs after either. */
function servingRun(db: Reader, row: Receipt): string | undefined {
  return db.select({ id: runs.id }).from(runs).where(and(
    eq(runs.projectId, row.projectId), eq(runs.kind, row.kind), eq(runs.trigger, RunTriggers.scheduled),
    inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]), gte(runs.finishedAt, row.dueAt),
  )).orderBy(desc(runs.finishedAt)).get()?.id
}

/** How often a refresh waiting behind a running sync of its kind checks again. */
const WAITING_CHECK_MS = 30_000

type Timer = typeof schedules.$inferSelect

function timer(db: Reader, projectId: string, kind: SchedulableRunKind) {
  const table = scheduleTableForKind(kind)
  return db.select().from(table).where(and(eq(table.projectId, projectId), eq(table.kind, kind))).get()
}

// Before migration 237 GBP and Ads timers added to the combined cadence.
function legacyPair(owner: Timer, other: Timer | undefined): boolean {
  return owner.integrationEnabled === null && other?.integrationEnabled === null
}

function coveredByOtherTimer(owner: Timer, other: Timer | undefined, kind: RefreshKind, dueAt: string): boolean {
  if (!other) return false
  if (owner.kind === SchedulableRunKinds['data-refresh'] && isScheduleEnabled(other) && !legacyPair(owner, other)) return true
  if (!other.lastRunAt || other.lastRunAt < dueAt) return false
  // A sibling edit changes updatedAt, and a receipt can outlive its owner.
  // Only a scheduler that reserved work stamped this exact firing time.
  if (other.lastRefreshReservedAt === other.lastRunAt) return false
  log.warn('skip.ambiguous-legacy-dispatch', {
    projectId: owner.projectId, kind, dueAt, otherLastRunAt: other.lastRunAt,
    msg: `Skipped ${kind} due at ${dueAt}. Another timer fired at ${other.lastRunAt} without a matching receipt. Check run history before retrying.`,
  })
  return true
}

/** A later tick can reuse a pending receipt only for an unchanged timer and selection. */
function canCoalesceRefresh(
  receipt: { scheduleId: string; scheduleVersion: string; revision: string; finishedAt: string | null },
  id: string,
  version: string,
  revision: string,
): boolean {
  return (receipt.finishedAt === null || receipt.finishedAt === '') && receipt.scheduleId === id
    && receipt.scheduleVersion === version && receipt.revision === revision
}

/** Called inside the same write transaction that advances the schedule. A receipt
 * outlives its schedule so changing owners cannot dispatch a slot a second time. */
export function reserveRefreshes(
  tx: Pick<DatabaseClient, 'select' | 'insert' | 'update'>,
  schedule: Timer,
  domain: string,
  dueAt: string,
  previousVersion: string,
  revision: RefreshRevision | undefined,
  directRunId?: string,
): boolean {
  const { projectId } = schedule
  const bundle = schedule.kind === SchedulableRunKinds['data-refresh']
  const kinds = isRefreshKind(schedule.kind) ? [schedule.kind] : refreshKinds
  // Timer bookkeeping is not an operator edit. Keep the oldest outstanding
  // request in its queue position while coalescing ticks from this same timer.
  carryScheduledRefreshes(tx, schedule.id, previousVersion, schedule.updatedAt)
  let reserved = false
  for (const kind of kinds) {
    const other = timer(tx, projectId, bundle ? kind : SchedulableRunKinds['data-refresh'])
    if (coveredByOtherTimer(schedule, other, kind, dueAt)) continue
    const previous = tx.select().from(receipts).where(and(eq(receipts.projectId, projectId), eq(receipts.kind, kind))).get()
    if (previous && (previous.dueAt > dueAt || (previous.startedAt && !previous.finishedAt))) continue
    if (previous?.dueAt === dueAt) {
      // A direct callback can take its own slot from an unstarted bundle.
      // The atomic replacement invalidates the pending receipt before any POST.
      if (!directRunId || previous.startedAt || previous.finishedAt || !legacyPair(schedule, other) || previous.scheduleId !== other?.id) continue
    }
    // A dedicated GBP or Ads timer hands off its own run in this transaction,
    // so it cannot start beside an active one. A queued refresh waits instead.
    const active = directRunId ? activeRun(tx, projectId, kind) : undefined
    if (active) {
      log.info('refresh.skipped-active', { projectId, kind, dueAt, activeRunId: active })
      continue
    }
    const currentRevision = revision?.(projectId, kind, domain) ?? ''
    if (previous && canCoalesceRefresh(previous, schedule.id, schedule.updatedAt, currentRevision)) continue
    // Dedicated GBP and OpenAI Ads already hand off a real run in this transaction.
    const direct = directRunId ? schedule.lastRunAt : null
    const receipt = {
      id: randomUUID(), projectId, kind, dueAt, scheduleId: schedule.id, scheduleVersion: schedule.updatedAt,
      revision: currentRevision, startedAt: direct, finishedAt: direct,
    }
    tx.insert(receipts).values(receipt).onConflictDoUpdate({
      target: [receipts.projectId, receipts.kind], set: receipt,
    }).run()
    if (directRunId) {
      tx.insert(runs).values({
        id: directRunId, projectId, kind, status: RunStatuses.queued,
        trigger: RunTriggers.scheduled, createdAt: schedule.lastRunAt!,
      }).run()
    }
    reserved = true
  }
  return reserved
}

interface Dispatch {
  receipt: Receipt
  name: string
  claimed: boolean
  worker?: Promise<unknown>
  bingKey?: string
  released?: boolean
  /** The claim met a sync that started after the drain checked: wait behind it. */
  requeue?: boolean
}

const bingSync = SchedulableRunKinds['bing-sync']
const bingInspect = SchedulableRunKinds['bing-inspect-sitemap']
const pending = and(isNull(receipts.startedAt), isNull(receipts.finishedAt))

/** One bounded queue per server. SQLite holds the backlog. Only the injected
 * request can consume its own claim, even during a concurrent manual POST. */
export class RefreshQueue {
  private readonly scope = new AsyncLocalStorage<Dispatch>()
  private readonly activeBingKeys = new Set<string>()
  // The active run each project and kind last waited on, logged once per run.
  private readonly waitingOn = new Map<string, string>()
  private waitingCheck: ReturnType<typeof setTimeout> | undefined
  private wakeQueued = false
  private active = 0
  private stopped = false

  constructor(
    private readonly db: DatabaseClient,
    private readonly revision: RefreshRevision,
    private readonly dispatch: (project: string, kind: RefreshKind, now: Date) => Promise<void>,
    private readonly config: CanonryConfig,
  ) {}

  recover(): void {
    // A POST may already have reached a provider. Never retry this handoff.
    const now = new Date().toISOString()
    this.db.update(receipts).set({ finishedAt: now }).where(and(isNull(receipts.finishedAt), or(
      isNotNull(receipts.startedAt),
      inArray(receipts.scheduleId, this.db.select({ id: allSchedules.id }).from(allSchedules).where(lte(allSchedules.nextRunAt, now))),
    ))).run()
    // Reconcile before scheduler.start() can advance a rolled-back bundle.
    const overlaps = this.db.select({ row: receipts }).from(receipts).innerJoin(schedules, and(
      eq(schedules.projectId, receipts.projectId), eq(schedules.kind, SchedulableRunKinds['data-refresh']),
      ne(schedules.id, receipts.scheduleId), lte(receipts.dueAt, schedules.lastRunAt),
    )).where(pending).all()
    for (const { row } of overlaps) {
      if (!this.current(row)) this.db.update(receipts).set({ finishedAt: now }).where(and(eq(receipts.id, row.id), pending)).run()
    }
    this.wake()
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.waitingCheck)
  }

  private current(row: Receipt) {
    const { projectId, kind } = row
    if (!isRefreshKind(kind)) return
    const schedule = this.db.select({ owner: getViewSelectedFields(allSchedules) }).from(receipts).innerJoin(allSchedules, and(
      eq(allSchedules.id, receipts.scheduleId), eq(allSchedules.projectId, projectId),
      eq(allSchedules.updatedAt, receipts.scheduleVersion),
    )).where(and(eq(receipts.id, row.id), isNull(receipts.finishedAt))).get()?.owner
    if (!schedule || !isScheduleEnabled(schedule) || !schedule.nextRunAt || !Number.isFinite(Date.parse(schedule.nextRunAt))) return
    const bundle = schedule.kind === SchedulableRunKinds['data-refresh']
    if (!bundle && schedule.kind !== kind) return
    const other = timer(this.db, projectId, bundle ? kind : SchedulableRunKinds['data-refresh'])
    if (coveredByOtherTimer(schedule, other, kind, row.dueAt)) return
    const project = this.db.select({ name: projects.name, domain: projects.canonicalDomain }).from(projects)
      .where(eq(projects.id, projectId)).get()
    if (project && this.revision(projectId, kind, project.domain) === row.revision) return project.name
  }

  claim(project: string, kind: RunKind): boolean {
    const context = this.scope.getStore()
    if (!context) return false
    const { receipt } = context
    if (context.claimed || receipt.kind !== kind || project !== context.name || this.current(receipt) !== project) {
      throw conflict('Scheduled refresh is no longer current')
    }
    if (activeRun(this.db, receipt.projectId, receipt.kind)) {
      // A sync of this kind started after the drain checked. Nothing reached a
      // provider yet, so return the receipt to the queue to wait behind it.
      context.requeue = true
      throw conflict('Scheduled refresh is waiting for a running sync of its kind')
    }
    context.claimed = true
    return true
  }

  /** Whether this dispatch's claim met a newly started sync, so the refresh
   * went back to the queue to run after it (see claim). */
  requeued(): boolean {
    return this.scope.getStore()?.requeue === true
  }

  /** The endpoint may acknowledge a queued run long before provider I/O finishes. */
  track(worker: Promise<unknown>): void {
    const context = this.scope.getStore()
    if (context?.claimed) context.worker = worker
  }

  /** The refresh is done. Its follow-up GSC coverage sweep can take hours, and
   * that sweep's own in-flight and spacing guards bound it, so it runs outside
   * the queue: free the slot, the Bing key and the receipt now. */
  releaseSlot(): void {
    const context = this.scope.getStore()
    if (context) this.release(context)
  }

  private release(context: Dispatch): void {
    if (context.released) return
    context.released = true
    if (context.bingKey) this.activeBingKeys.delete(context.bingKey)
    this.active--
    // Once shutdown closes the database, a started receipt is left for the
    // next boot's recover() to close as possibly sent.
    if (!this.db.$client.open) return
    const { receipt } = context
    // A request can also answer without a claim while a sync of its kind
    // runs: POST /ads/sync returns that run. Either way nothing reached a
    // provider, so the refresh goes back to the queue to wait for that sync,
    // even while the server stops.
    if (context.requeue || (!context.claimed && activeRun(this.db, receipt.projectId, receipt.kind))) {
      this.db.update(receipts).set({ startedAt: null }).where(eq(receipts.id, receipt.id)).run()
    } else if (!this.stopped) {
      this.db.update(receipts).set({ finishedAt: new Date().toISOString() }).where(eq(receipts.id, receipt.id)).run()
    }
    if (!this.stopped) this.wake()
  }

  /** Recheck the owner and selection between sources or after waiting for a Bing lane. */
  canStart(runId?: string): boolean {
    const context = this.scope.getStore()
    if (!context || this.current(context.receipt) === context.name) return true
    if (runId === undefined) return false
    this.db.update(runs).set({
      status: RunStatuses.failed, finishedAt: new Date().toISOString(),
      error: serializeRunError({ message: 'Scheduled refresh changed while waiting' }),
    }).where(syncRunInState(runId, context.receipt.projectId, context.receipt.kind, RunStatuses.queued)).run()
    return false
  }

  private oldestPending(filter?: SQL) {
    return this.db.select({ row: receipts, domain: projects.canonicalDomain }).from(receipts)
      .innerJoin(projects, eq(projects.id, receipts.projectId)).where(and(pending, filter))
      .orderBy(receipts.dueAt).limit(1).get()
  }

  private nextReceipt(keys: ReadonlyMap<string, string>, waiting: readonly string[]) {
    const blocked = [...keys].filter(([, key]) => this.activeBingKeys.has(key)).map(([domain]) => domain)
    const laneFree = blocked.length ? or(
      notInArray(receipts.kind, [bingSync, bingInspect]), notInArray(projects.canonicalDomain, blocked),
    ) : undefined
    const deferredInspections: string[] = []
    for (;;) {
      const next = this.oldestPending(and(laneFree, waiting.length ? notInArray(receipts.id, [...waiting]) : undefined, deferredInspections.length ? or(
        ne(receipts.kind, bingInspect), notInArray(projects.canonicalDomain, deferredInspections),
      ) : undefined))
      if (!next) return
      const { row, domain } = next
      const key = row.kind === bingSync || row.kind === bingInspect ? keys.get(domain) : undefined
      if (key && row.kind === bingInspect) {
        // Keep inspections pending while the lane is busy. A sync may join a
        // manual job's lane so it goes ahead of other waiting inspections.
        const domains = [...keys].filter(([, candidate]) => candidate === key).map(([host]) => host)
        if (deferUntilBingLaneIdle(key, this.wake)
          || this.oldestPending(and(eq(receipts.kind, bingSync), inArray(projects.canonicalDomain, domains)))) {
          deferredInspections.push(...domains)
          continue
        }
      }
      return { row, key }
    }
  }

  // Let timers firing together reserve their receipts before choosing a job.
  readonly wake = (): void => {
    if (this.wakeQueued || this.stopped || this.active >= 3) return
    this.wakeQueued = true
    setImmediate(() => {
      this.wakeQueued = false
      if (this.stopped) return
      try {
        this.drain()
      } catch (err) {
        log.error('queue.failed', { error: describeError(err) })
      }
    })
  }

  private drain(): void {
    // Match runBingJob's first connection for the project's exact canonical domain.
    const keys = new Map<string, string>()
    for (const { domain } of this.config.bing?.connections ?? []) {
      const account = bingAccountFor(this.config, domain)
      if (account) keys.set(domain, credentialGateKey('bing', account))
    }
    const waiting: string[] = []
    while (!this.stopped && this.active < 3) {
      const next = this.nextReceipt(keys, waiting)
      if (!next) break
      const { row, key } = next
      const name = this.current(row)
      const lane = `${row.projectId}:${row.kind}`
      const active = name ? activeRun(this.db, row.projectId, row.kind) : undefined
      if (active) {
        // A sync of this kind is running. Wait for it: only a scheduled
        // sync's success serves this refresh (see servingRun).
        waiting.push(row.id)
        if (this.waitingOn.get(lane) !== active) {
          this.waitingOn.set(lane, active)
          log.info('refresh.waiting', { projectId: row.projectId, kind: row.kind, dueAt: row.dueAt, activeRunId: active })
        }
        continue
      }
      this.waitingOn.delete(lane)
      const servedBy = name ? servingRun(this.db, row) : undefined
      const now = new Date()
      const start = !!name && !servedBy
      const claimed = this.db.update(receipts).set(start ? { startedAt: now.toISOString() } : { finishedAt: now.toISOString() })
        .where(and(eq(receipts.id, row.id), pending)).run()
      if (claimed.changes && servedBy) {
        log.info('refresh.served', { projectId: row.projectId, kind: row.kind, dueAt: row.dueAt, runId: servedBy })
      }
      if (!claimed.changes || !start || !name) continue
      const context: Dispatch = { receipt: row, name, claimed: false, bingKey: key }
      if (key) this.activeBingKeys.add(key)
      this.active++
      void this.scope.run(context, async () => {
        try {
          await this.dispatch(name, row.kind, now)
        } finally {
          await context.worker
        }
      }).finally(() => this.release(context))
        .catch((err: unknown) => log.error('dispatch.failed', { kind: row.kind, error: describeError(err) }))
    }
    // Nothing reports when a manual sync settles, so check again later.
    if (waiting.length && !this.stopped && this.waitingCheck === undefined) {
      this.waitingCheck = setTimeout(() => {
        this.waitingCheck = undefined
        this.wake()
      }, WAITING_CHECK_MS)
      this.waitingCheck.unref()
    }
  }
}
