import crypto from 'node:crypto'
import cron, { type ScheduledTask } from 'node-cron'
import { and, eq, inArray, isNotNull, isNull, lte, notExists, or, sql } from 'drizzle-orm'
import { queueRunIfProjectIdle, reconciledRunAt, nextRunFromCron, nextRunFromSchedule, ensureCurrentQueryBasketRevision, hasOutstandingProviderBatch, latestQueryBasketRevision, schedulerRunsCron } from '@canonry/canonry-api-routes'
import type { DatabaseClient } from '@canonry/canonry-db'
import { allSchedules, carryScheduledRefreshes, gbpLocations, schedules, scheduleTableForKind, scheduleTableForRow, projects, runs, siteCrawlRunRequests } from '@canonry/canonry-db'
import type { CalendarRecurrence, ProviderName, ProviderRouteFamily, LocationContext, SchedulableRunKind } from '@canonry/canonry-contracts'
import {
  SchedulableRunKinds,
  isRefreshKind,
  isScheduleEnabled,
  schedulableRunKindSchema,
  calendarRecurrenceSchema,
  describeBatchIneligibility,
  OutcomeReasonCodes,
  OutcomeStatuses,
  OutcomeSurfaces,
  OutcomeTriggers,
  RunKinds,
  RunStatuses,
  RunTriggers,
  normalizeSiteAuditRunRequest,
  resolveSiteAuditDomains,
  nextScheduleUpdatedAt,
  siteAuditRequestIdentity,
  siteAuditScheduleChecks,
  describeError,
  FeatureNames,
  type FeatureCompletedProperties,
  type OutcomeReasonCode,
  type OutcomeTrigger,
} from '@canonry/canonry-contracts'
import { reserveRefreshes, type RefreshRevision } from './refresh-queue.js'
import { createLogger } from './logger.js'
import { createOutcomeSampler, outcomeFailure, trackFeatureCompleted } from './outcome-telemetry.js'
import { buildRunRefusedProps } from './run-telemetry.js'
import { syncRunInState } from './sync-claim.js'
import { failUnclaimedRun } from './sync-outcome.js'
import { trackEvent } from './telemetry.js'

const log = createLogger('Scheduler')

/** Whether a schedule slot fired or why not. The work it hands off reports its own outcome. */
type SlotOutcome = Pick<FeatureCompletedProperties, 'status' | 'reasonCode' | 'errorName'>
const SLOT_FIRED: SlotOutcome = { status: OutcomeStatuses.succeeded }
const slotSkipped = (reasonCode: OutcomeReasonCode): SlotOutcome => ({ status: OutcomeStatuses.skipped, reasonCode })
const slotFailed = (reasonCode: OutcomeReasonCode): SlotOutcome => ({ status: OutcomeStatuses.failed, reasonCode })

/** Default cadence for the health schedule seeded for each project. */
export const DEFAULT_HEALTH_CRON = '0 */6 * * *'

/**
 * Background work starts up to this long after its cron minute, at a fixed
 * offset per project and kind. Every project's hourly syncs and the 6-hourly
 * health pass used to start in the same second; that burst of DNS lookups and
 * token refreshes is what failed one of them now and then.
 */
export const SCHEDULE_SPREAD_MS = 120_000

/** A live server retries a calendar GBP start that failed this often... */
const GBP_START_RETRY_MS = 60_000
/** ...until this long after the run was queued, or the timer's next occurrence if sooner. Then it fails the run. */
const GBP_START_RETRY_WINDOW_MS = 600_000

function gbpRetryExpired(ageMs: number, now: number, nextOccurrence: number): boolean {
  return ageMs >= GBP_START_RETRY_WINDOW_MS || now + GBP_START_RETRY_MS >= nextOccurrence
}

/** A catch-up tick advances the high-water mark without dispatching twice. */
function cronTickAction(instant: number, previous: number | undefined, first: number | undefined, caughtUp: number | undefined): 'discard' | 'remember' | 'fire' {
  if ((previous !== undefined && instant <= previous) || (first !== undefined && instant < first)) return 'discard'
  return instant === caughtUp ? 'remember' : 'fire'
}

/** Sweeps keep their exact minute: someone picked it. Everything else spreads. */
const UNSPREAD_KINDS: ReadonlySet<SchedulableRunKind> = new Set([SchedulableRunKinds['answer-visibility']])

/** The stored next run, or null when it is missing or is not a time as the
 * scheduler writes it (`toISOString()`). A hand edit or a restored database
 * can leave other text, such as '1' or '2026-09-23 10:00:00': Date.parse reads
 * it, but stored times are compared as text, so registration replaces it. */
function storedRunAt(value: string | null | undefined): string | null {
  if (!value) return null
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString() === value ? value : null
}

/** A stable offset in [0, spreadMs) for one project's scheduled kind: the same every hour. */
export function scheduleSpreadMs(projectId: string, kind: string, spreadMs = SCHEDULE_SPREAD_MS): number {
  if (spreadMs <= 0) return 0
  return crypto.createHash('sha256').update(`${projectId}:${kind}`).digest().readUInt32BE(0) % spreadMs
}

/**
 * Ensure one default doctor schedule exists for a project.
 *
 * This is deliberately callable from the project-created lifecycle hook so a
 * new project receives its schedule when it is created, not as a side effect
 * of constructing a server that may never bind. The unique project/kind index
 * makes concurrent create/startup reconciliation idempotent.
 */
export function ensureDefaultHealthSchedule(
  db: DatabaseClient,
  projectId: string,
  now = new Date().toISOString(),
): boolean {
  const result = db.insert(schedules).values({
    id: crypto.randomUUID(),
    projectId,
    kind: SchedulableRunKinds.doctor,
    cronExpr: DEFAULT_HEALTH_CRON,
    timezone: 'UTC',
    enabled: true,
    enabledAt: now,
    providers: [],
    nextRunAt: nextRunFromCron(DEFAULT_HEALTH_CRON, 'UTC'),
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing().run()
  return result.changes === 1
}

export interface SchedulerCallbacks {
  /** Fired when an answer-visibility schedule triggers. Existing canonry callsites wire this to the JobRunner. */
  onRunCreated: (runId: string, projectId: string, providers?: ProviderName[], location?: LocationContext | null) => void
  /**
   * Providers this host can actually run. A project with an empty provider
   * list means "all configured" — without this the scheduler cannot resolve
   * that to anything, and a scheduled plan sweep would have no roster to
   * measure against while a hand-triggered one worked fine.
   */
  getRunnableProviderNames?: () => readonly string[]
  /** Route families of every known adapter, so a routed connection never joins "all configured". */
  getProviderRouteFamilies?: () => readonly ProviderRouteFamily[]
  /** Provider → the model this host has it pointed at, frozen onto plan runs. */
  getEffectiveProviderModels?: () => Readonly<Record<string, string>>
  /**
   * Providers this host can dispatch to a batch API (adapter capability AND
   * `providers.<name>.batch.enabled`). A scheduled sweep batches the ones its
   * project marks `batch`; omitted means none, so every sweep runs sync.
   */
  getBatchEligibleProviderNames?: () => readonly string[]
  /**
   * Fired when a traffic-sync schedule triggers. Receives the project's name
   * and the configured source UUID — the host wires this to the existing
   * `POST /traffic/sources/:id/sync` flow (typically via `ApiClient.trafficSync`).
   * Fire-and-forget: errors are logged by the host, not by the scheduler.
   */
  onTrafficSyncRequested?: (projectName: string, sourceId: string) => void
  /** Stable grant identity only. A missing or replaced grant invalidates recovery. */
  getGbpGrantId?: (domain: string) => string | undefined
  /**
   * Fired when a gbp-sync schedule triggers. Unlike traffic-sync (which has the
   * endpoint own run-row creation), the scheduler creates the `gbp-sync` run
   * row here — mirroring the answer-visibility path — and hands the host the
   * `runId` so it can run the same worker the manual `POST /gbp/sync` route uses.
   * GBP needs no `sourceId`: it syncs the project's selected locations.
   * Fire-and-forget: errors are logged by the host, not by the scheduler.
   */
  onGbpSyncRequested?: (runId: string, projectId: string) => void
  /**
   * Fired when an ads-sync schedule triggers. Like gbp-sync, the scheduler
   * creates the `ads-sync` run row and hands the host the runId; the host
   * runs the same worker the manual ads-sync route uses. Ads needs no
   * `sourceId`: it syncs the project's single connected ad account.
   * Fire-and-forget: errors are logged by the host, not by the scheduler.
   */
  onAdsSyncRequested?: (runId: string, projectId: string) => void
  /** Wake the host queue after the schedule and all its child reservations commit. */
  onDataRefreshRequested?: (projectName: string) => void
  getRefreshRevision?: RefreshRevision
  /**
   * Fired when a doctor schedule triggers. The host runs the health checks and
   * decides whether the outcome is worth notifying. No run row: doctor measures
   * the instrument rather than producing findings, so it has nothing to attach
   * results to and must never displace a real sweep on the dashboard.
   * Fire-and-forget.
   */
  onDoctorRequested?: (projectName: string) => void
  /**
   * Fired when a backlinks-sync schedule triggers. The host re-probes Common
   * Crawl for the latest hyperlink-graph release and, when a newer rolling
   * window is published, runs the workspace-level release sync (which
   * auto-extracts per-project backlinks for projects with `autoExtractBacklinks`).
   * The Common Crawl sync is workspace-GLOBAL, so the scheduler creates no
   * per-project run row here — it only fires the trigger. The host owns the
   * de-dupe gate (skip when the newest release is already synced) and error
   * logging. Fire-and-forget.
   */
  onBacklinksSyncRequested?: (projectName: string) => void
  /**
   * Fired when a site-audit (Agent Readiness) schedule triggers. The scheduler
   * owns run-row creation (like gbp-sync) so it can hand the host a runId; the
   * host runs the same worker the manual POST /agent-readiness/runs route uses,
   * with `opts.maxPages` as its page budget: a scheduled audit covers the full
   * site, up to the hard page limit, the same budget a manual run defaults to.
   * A site-audit needs no `sourceId` / providers. Skipped (without orphaning a
   * run row) when a site-audit run is already in flight for the project, since
   * a full-site crawl can run for minutes. Fire-and-forget.
   */
  onSiteAuditRequested?: (runId: string, projectId: string, opts: { maxPages: number; checkDeadLinks: boolean; includeGeo: boolean; includeAgentSkills: boolean; sites: string[] }) => void
  /**
   * Fired when a seo-sync schedule triggers. The host starts one paid SEO
   * refresh per saved profile under the host's SEO spending policy; each
   * admitted refresh creates its own `seo-sync` run, and one that cannot be
   * admitted leaves a failed run with the reason. `occurrence` identifies this
   * firing (UTC minute), so a repeated fire of the same slot replays the
   * earlier receipts instead of paying twice. Skipped while a seo-sync run is
   * queued or running for the project. Fire-and-forget.
   */
  onSeoSyncRequested?: (input: { scheduleId: string; projectId: string; occurrence: string }) => void
}

/** Scheduler tasks are keyed by `(projectId, kind)` so a project can run an
 *  answer-visibility schedule AND a traffic-sync schedule independently. */
function taskKey(projectId: string, kind: SchedulableRunKind): string {
  return `${projectId}::${kind}`
}

type SchedulerTask = Pick<ScheduledTask, 'stop' | 'destroy'> & Partial<Pick<ScheduledTask, 'match'>>
type Timer = typeof schedules.$inferSelect
interface CronRegistration { preserveNextRunAt?: boolean; caughtUpAt?: number; firstRunAt?: string | null }
type CalendarSlot = Pick<Timer, 'nextRunAt' | 'updatedAt'>

function refreshSchedule(kind: string): boolean {
  return kind === SchedulableRunKinds['data-refresh'] || isRefreshKind(kind)
}

function claimsOnAdmission(kind: SchedulableRunKind): boolean {
  return kind === SchedulableRunKinds['answer-visibility'] || refreshSchedule(kind)
}

function scheduleRecurrence(schedule: typeof schedules.$inferSelect): CalendarRecurrence | null {
  if (!schedule.recurrence) return null
  return calendarRecurrenceSchema.safeParse(schedule.recurrence).data ?? null
}

export class Scheduler {
  private db: DatabaseClient
  private callbacks: SchedulerCallbacks
  private tasks = new Map<string, SchedulerTask>()
  /** A cron can fire every minute, so slot outcomes are sampled per status and reason. */
  private readonly sampleSlot = createOutcomeSampler({ burst: 5, refillMs: 30 * 60_000 })
  /** How far background work may start after its cron minute; 0 starts it on the minute. */
  private readonly spreadMs: number
  /** Spread starts waiting to fire, by task key, so stopping a task cancels its start too. */
  private readonly spreadTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; fire: () => void }>()
  /** Retries of calendar GBP starts that failed, by run id. Stopping cancels them. */
  private readonly gbpStartRetries = new Map<string, ReturnType<typeof setTimeout>>()
  private stopped = false

  constructor(db: DatabaseClient, callbacks: SchedulerCallbacks, options: { spreadMs?: number } = {}) {
    this.db = db
    this.callbacks = callbacks
    this.spreadMs = options.spreadMs ?? 0
  }

  /**
   * Give every project a health schedule if it has never had one.
   *
   * Ships the schedule with the feature. The six checks that existed before
   * this had never run on a live instance because nothing scheduled them, and
   * a health check nobody enables is indistinguishable from no health check.
   *
   * Keyed on the row EXISTING, not on it being enabled, so an operator who
   * deliberately turns this off keeps it off across restarts. Seeded here
   * rather than in a migration because migrations must stay additive to remain
   * downgrade-safe, and inserting rows is a data mutation.
   *
   * Every 6h, not daily: the cadence has to be shorter than the time-to-damage
   * it guards. A Vercel source begins discarding traffic once it is 24h behind,
   * so a daily pass could only ever observe the loss after it started.
   */
  private ensureHealthSchedules(): void {
    const projectsWithoutHealth = this.db
      .select({ id: projects.id })
      .from(projects)
      .where(notExists(
        this.db.select({ one: sql`1` }).from(schedules).where(and(
          eq(schedules.projectId, projects.id),
          eq(schedules.kind, SchedulableRunKinds.doctor),
        )),
      ))
      .all()
    if (projectsWithoutHealth.length === 0) return
    const now = new Date().toISOString()
    let seeded = 0
    for (const project of projectsWithoutHealth) {
      if (ensureDefaultHealthSchedule(this.db, project.id, now)) seeded += 1
    }
    if (seeded > 0) {
      log.info('health-schedule.seeded', { projectCount: seeded, cron: DEFAULT_HEALTH_CRON })
    }
  }

  /**
   * Record each project's current query set as basket revision 1 if it has
   * never been recorded. Minting normally happens when a sweep is queued, but a
   * project whose sweeps are manual (the common cadence: twice a month) would
   * otherwise keep its analytics on the pre-basket date heuristic for weeks
   * after the feature ships — with the chart still hiding exactly the history
   * the basket exists to recover. Boot is the moment the current set is known
   * and nothing has to be guessed, and ensureCurrentQueryBasketRevision is
   * idempotent, so restarts are no-ops and an unchanged set never churns
   * revisions. Runs are NOT stamped retroactively: the revision describes the
   * set as of now, and historical runs keep their null stamp.
   */
  private ensureQueryBaskets(): void {
    const allProjects = this.db.select({ id: projects.id }).from(projects).all()
    let minted = 0
    for (const project of allProjects) {
      try {
        const previous = latestQueryBasketRevision(this.db, project.id)?.revision ?? null
        const current = ensureCurrentQueryBasketRevision(this.db, project.id)
        if (current !== null && current.revision !== previous) minted += 1
      } catch (err) {
        log.warn('query-basket.mint-failed', { projectId: project.id, err: String(err) })
      }
    }
    if (minted > 0) log.info('query-basket.ensured', { projectCount: minted })
  }

  /** Load all enabled schedules from DB and register cron jobs. */
  start(beforeCatchUp?: () => void): void {
    this.stopped = false
    this.ensureHealthSchedules()
    this.ensureQueryBaskets()

    const query = this.db
      .select()
      .from(allSchedules)
      .where(or(eq(allSchedules.enabled, true), eq(allSchedules.integrationEnabled, true)))
      // Check older slots before a later catch-up overwrites 7.172 firing times.
      .orderBy(allSchedules.nextRunAt)
    let enabled = query.all()
    // Repair both tables before queue recovery or a sibling can claim a
    // false slot. A prediction correction keeps the pending receipt's revision.
    let repaired = false
    const failed = new Set<string>()
    for (const row of enabled) {
      // Registration replaces a value that is not a time.
      if (!isScheduleEnabled(row) || !row.nextRunAt || !storedRunAt(row.nextRunAt)) continue
      try {
        const nextRunAt = reconciledRunAt(row)
        if (!nextRunAt || row.nextRunAt === nextRunAt) continue
        const table = scheduleTableForRow(row)
        this.db.update(table).set({ nextRunAt }).where(and(
          eq(table.id, row.id), eq(table.updatedAt, row.updatedAt), eq(table.nextRunAt, row.nextRunAt),
        )).run()
        repaired = true
      } catch (err) {
        failed.add(row.id)
        log.error('schedule.start-failed', { projectId: row.projectId, kind: row.kind, error: describeError(err) })
      }
    }
    if (repaired) enabled = query.all()
    beforeCatchUp?.()

    for (const schedule of enabled) {
      if (failed.has(schedule.id) || !isScheduleEnabled(schedule) || !schedulableRunKindSchema.safeParse(schedule.kind).success) continue
      // One schedule that cannot start must not keep the others, or the
      // server, from starting: it is logged and skipped.
      try {
        this.startSchedule(schedule)
      } catch (err) {
        log.error('schedule.start-failed', { projectId: schedule.projectId, kind: schedule.kind, error: describeError(err) })
      }
    }

    log.info('started', { scheduleCount: enabled.length })
  }

  private gbpDispatchKey(schedule: typeof schedules.$inferSelect, runId: string, domain: string): string | null {
    const grant = this.callbacks.getGbpGrantId?.(domain)
    if (!grant) return null
    const selected = this.db.select({ id: gbpLocations.id, account: gbpLocations.accountName, name: gbpLocations.locationName }).from(gbpLocations)
      .where(and(eq(gbpLocations.projectId, schedule.projectId), eq(gbpLocations.selected, true)))
      .orderBy(gbpLocations.id).all()
    if (!selected.length) return null
    // Bind one admission to the authorization and scope it had before the crash.
    return crypto.createHash('sha256').update(JSON.stringify([
      1, schedule.id, runId, schedule.updatedAt, schedule.nextRunAt, domain, grant, selected,
    ])).digest('hex')
  }

  /** When a queued calendar GBP run is still bound to the grant, locations and
   * occurrence it was admitted for, so a restart can resume it: the time of
   * the timer's next occurrence, whose claim ends that binding. Else null. */
  private gbpResumableUntil(runId: string, projectId: string): number | null {
    const row = this.db.select({ schedule: schedules, domain: projects.canonicalDomain }).from(schedules)
      .innerJoin(projects, eq(projects.id, schedules.projectId)).where(and(
        eq(schedules.projectId, projectId), eq(schedules.kind, SchedulableRunKinds['gbp-sync']),
        eq(schedules.enabled, true), isNotNull(schedules.calendarDispatch),
      )).get()
    const schedule = row?.schedule
    const nextRunAt = storedRunAt(schedule?.nextRunAt)
    if (!row || !schedule?.calendarDispatch || !scheduleRecurrence(schedule) || !nextRunAt) return null
    const until = Date.parse(nextRunAt)
    return until > Date.now() && schedule.calendarDispatch === this.gbpDispatchKey(schedule, runId, row.domain) ? until : null
  }

  resumeGbpSync(runId: string, projectId: string): boolean {
    if (!this.callbacks.onGbpSyncRequested || this.gbpResumableUntil(runId, projectId) === null) return false
    this.callbacks.onGbpSyncRequested(runId, projectId)
    return true
  }

  /**
   * A GBP or Ads sync whose start threw left its run queued, and a queued run
   * blocks every later occurrence of the timer, so fail it. A calendar GBP run
   * that a restart can still resume (see resumeGbpSync) gets retries instead:
   * once a minute while this server runs, until ten minutes after it was
   * queued or the timer's next occurrence, whichever is first. A stopped
   * scheduler leaves it queued for the next boot.
   */
  failUnstartedSync(runId: string, projectId: string, kind: typeof RunKinds['gbp-sync'] | typeof RunKinds['ads-sync'], err: unknown): void {
    if (kind === RunKinds['ads-sync']) {
      failUnclaimedRun(this.db, runId, projectId, kind, FeatureNames.openai_ads, 'sync', err)
      return
    }
    try {
      const until = this.gbpResumableUntil(runId, projectId)
      if (until !== null && this.keepGbpStart(runId, projectId, until, err)) return
    } catch (check) {
      log.warn('gbp-sync.resume-check-failed', { projectId, runId, error: describeError(check) })
    }
    failUnclaimedRun(this.db, runId, projectId, kind, FeatureNames.gbp, 'sync', err)
  }

  /**
   * Whether a resumable calendar GBP run stays queued: for the next boot, or
   * for a retry here. A retry must come before the timer's next occurrence
   * (`until`). That occurrence finds the run still queued, so it starts no
   * run, and its claim ends the binding, so the retry could only fail the
   * run. Failing it now lets that occurrence start a run of its own.
   */
  private keepGbpStart(runId: string, projectId: string, until: number, err: unknown): boolean {
    if (this.stopped) return true
    const unstarted = syncRunInState(runId, projectId, RunKinds['gbp-sync'], RunStatuses.queued)
    const run = this.db.select({ createdAt: runs.createdAt }).from(runs).where(unstarted).get()
    if (!run || gbpRetryExpired(Date.now() - Date.parse(run.createdAt), Date.now(), until)) return false
    clearTimeout(this.gbpStartRetries.get(runId))
    const retry = setTimeout(() => {
      this.gbpStartRetries.delete(runId)
      // A cancelled, claimed or finished run needs no start.
      if (!this.db.select({ id: runs.id }).from(runs).where(unstarted).get()) return
      try {
        if (this.resumeGbpSync(runId, projectId)) return
      } catch (again) {
        this.failUnstartedSync(runId, projectId, RunKinds['gbp-sync'], again)
        return
      }
      // The timer, its locations or its grant changed: nothing will resume this run.
      failUnclaimedRun(this.db, runId, projectId, RunKinds['gbp-sync'], FeatureNames.gbp, 'sync', err)
    }, GBP_START_RETRY_MS)
    retry.unref()
    this.gbpStartRetries.set(runId, retry)
    log.warn('gbp-sync.start-retry', { projectId, runId, retryInMs: GBP_START_RETRY_MS, error: describeError(err) })
    return true
  }

  private startSchedule(schedule: typeof schedules.$inferSelect): void {
    // Capture nextRunAt before registration so the check uses the stored DB
    // value, not a value that registerCronTask might have modified. A value
    // that is not a time names no missed slot, so registration replaces it.
    const missedRunAt = storedRunAt(schedule.nextRunAt)
    const recurrence = scheduleRecurrence(schedule)
    const registration: CronRegistration = { preserveNextRunAt: !!recurrence || refreshSchedule(schedule.kind), firstRunAt: missedRunAt }
    const registered = this.registerCronTask({ ...schedule, nextRunAt: missedRunAt }, registration)

    // Catch-up: if the scheduled slot was set but the server was down when
    // it was supposed to fire, trigger immediately. Calendar sweeps and refreshes
    // claim atomically with admission below; callback-only kinds retain the
    // cron-era at-most-once pre-dispatch claim (a process crash can skip it).
    if (registered && missedRunAt && Date.parse(missedRunAt) <= Date.now()) {
      const kind = schedule.kind as SchedulableRunKind
      const slot = recurrence && claimsOnAdmission(kind) ? schedule : undefined
      if (!recurrence || slot || this.claimCalendarOccurrence(schedule, missedRunAt, new Date())) {
        registration.caughtUpAt = Date.parse(missedRunAt)
        log.info('run.catch-up', { projectId: schedule.projectId, kind: schedule.kind, missedRunAt })
        this.triggerRun(schedule.id, schedule.projectId, kind, slot, OutcomeTriggers.startup)
      }
    }
  }

  /** Stop all cron tasks for graceful shutdown. */
  stop(): void {
    this.stopped = true
    for (const retry of this.gbpStartRetries.values()) clearTimeout(retry)
    this.gbpStartRetries.clear()
    for (const [key, task] of this.tasks) {
      this.stopTask(key, task, 'Stopped')
    }
    this.tasks.clear()
  }

  /**
   * Add or update a cron registration at runtime (called when schedule API
   * is used). Keyed by `(projectId, kind)` so a project's traffic-sync and
   * answer-visibility schedules can coexist independently.
   */
  upsert(projectId: string, kind: SchedulableRunKind): void {
    const key = taskKey(projectId, kind)
    const existing = this.tasks.get(key)
    if (existing) {
      this.stopTask(key, existing, 'Stopped')
      this.tasks.delete(key)
    }

    const table = scheduleTableForKind(kind)
    const schedule = this.db
      .select()
      .from(table)
      .where(and(eq(table.projectId, projectId), eq(table.kind, kind)))
      .get()

    if (schedule && isScheduleEnabled(schedule)) {
      this.registerCronTask(schedule)
    }
  }

  /** Remove a single cron registration (kind-scoped). */
  remove(projectId: string, kind: SchedulableRunKind): void {
    const key = taskKey(projectId, kind)
    const existing = this.tasks.get(key)
    if (existing) {
      this.stopTask(key, existing, 'Removed')
      this.tasks.delete(key)
    }
  }

  /** Remove ALL cron registrations for a project (used on project delete). */
  removeAllForProject(projectId: string): void {
    for (const kind of Object.values(SchedulableRunKinds)) {
      this.remove(projectId, kind)
    }
  }

  private stopTask(key: string, task: SchedulerTask, verb: 'Stopped' | 'Removed'): void {
    void task.stop()
    void task.destroy()
    const pending = this.spreadTimers.get(key)
    if (pending) {
      clearTimeout(pending.timer)
      this.spreadTimers.delete(key)
    }
    log.info(`task.${verb.toLowerCase()}`, { key })
  }

  /** Runtime timing writes must not restore a version already issued to a settings caller. */
  private updateScheduleTiming(
    schedule: Timer,
    timing: Pick<typeof schedules.$inferInsert, 'nextRunAt' | 'lastRunAt'>,
  ): void {
    const table = scheduleTableForRow(schedule)
    this.db.transaction((tx) => {
      // Read at the write boundary rather than using the row captured before
      // cron registration or run queueing. A newer persisted version wins.
      const current = tx.select({ updatedAt: table.updatedAt, recurrence: table.recurrence }).from(table)
        .where(eq(table.id, schedule.id)).get()
      if (!current) return
      const updatedAt = nextScheduleUpdatedAt(current.updatedAt)
      tx.update(table).set({
        ...timing,
        // A cron stamp identifies the writer across rollback. It can never
        // match the digest required to resume a calendar GBP admission.
        calendarDispatch: !current.recurrence && timing.lastRunAt ? timing.lastRunAt : undefined,
        updatedAt,
      }).where(eq(table.id, schedule.id)).run()
      // Timing bookkeeping is not an operator edit: keep the timer's queued refreshes.
      carryScheduledRefreshes(tx, schedule.id, current.updatedAt, updatedAt)
    })
  }

  private registerCronTask(schedule: typeof schedules.$inferSelect, options: CronRegistration = {}): boolean {
    const recurrence = scheduleRecurrence(schedule)
    if (recurrence) {
      this.registerCalendarTask(schedule, recurrence, options)
      return true
    }
    if (schedule.recurrence) {
      log.error('calendar.invalid', { projectId: schedule.projectId, kind: schedule.kind })
      return false
    }

    const { id: scheduleId, projectId, cronExpr, timezone } = schedule
    const kind = schedule.kind as SchedulableRunKind

    // node-cron's schedule() throws for a cron it reads but never matches, or
    // for a zone it does not know, so ask first instead of letting it throw.
    if (!schedulerRunsCron(cronExpr, timezone)) {
      log.error('cron.invalid', { projectId, kind, cronExpr, timezone })
      return false
    }

    const key = taskKey(projectId, kind)
    // Legacy combined and dedicated timers share a receipt. Never let jitter
    // reorder adjacent cron minutes, even if each timer runs only once a day.
    const windowMs = refreshSchedule(kind) && schedule.integrationEnabled === null ? Math.min(this.spreadMs, 60_000) : this.spreadMs
    let lastTick: number | undefined
    const onTick = (tick?: Date) => {
      if (this.tasks.get(key) !== task) return
      // A tick crossed during registration may already be queued by node-cron.
      // A clock change during registration can arm both timers for one tick.
      if (tick) {
        const instant = tick.getTime()
        const first = options.firstRunAt ? Date.parse(options.firstRunAt) : undefined
        const action = cronTickAction(instant, lastTick, first, options.caughtUpAt)
        if (action === 'discard') return
        lastTick = instant
        if (action === 'remember') return
      }
      const fire = () => {
        if (this.tasks.get(key) !== task) return
        this.triggerRun(scheduleId, projectId, kind, undefined, OutcomeTriggers.scheduled, tick)
      }
      // Flush the waiting occurrence with its own UTC tick after a stall.
      const overdue = this.spreadTimers.get(key)
      if (overdue) {
        clearTimeout(overdue.timer)
        this.spreadTimers.delete(key)
        overdue.fire()
      }
      // An irregular cron can have a short gap anywhere in its cycle.
      // Bound this delay by half its actual gap, measured from the tick.
      if (!windowMs || UNSPREAD_KINDS.has(kind)) return fire()
      const start = tick?.getTime() ?? Date.now()
      const next = nextRunFromCron(cronExpr, timezone, tick)
      const gapMs = next ? Date.parse(next) - start : 0
      const spreadMs = scheduleSpreadMs(projectId, kind, Math.min(windowMs, Math.floor(gapMs / 2)))
      const delayMs = start + spreadMs - Date.now()
      if (delayMs <= 0) return fire()
      const timer = setTimeout(() => {
        this.spreadTimers.delete(key)
        fire()
      }, delayMs)
      this.spreadTimers.set(key, { timer, fire })
    }
    const task = cron.schedule(cronExpr, context => onTick(context?.date), { timezone })
    this.tasks.set(key, task)
    const armed = task.getNextRun?.()
    const forecast = nextRunFromCron(cronExpr, timezone)
    const nextRunAt = forecast && options.firstRunAt && options.firstRunAt > forecast ? options.firstRunAt : forecast
    // Registration during the first copy of a repeated hour can skip a
    // still-future minute in the second copy. Cover only the gap before
    // node-cron's first tick. The regular task owns everything from then on.
    if (armed && nextRunAt && Date.parse(nextRunAt) < armed.getTime()) {
      let pending: ReturnType<typeof setTimeout>
      const arm = (due: Date) => {
        pending = setTimeout(() => {
          if (this.tasks.get(key) !== task) return
          onTick(due)
          const following = nextRunFromCron(cronExpr, timezone, due)
          if (following && Date.parse(following) < armed.getTime()) arm(new Date(following))
        }, Math.max(0, due.getTime() - Date.now()))
      }
      arm(new Date(nextRunAt))
      task.once('task:destroyed', () => clearTimeout(pending))
    }
    if (!options.preserveNextRunAt || !storedRunAt(schedule.nextRunAt)) {
      this.updateScheduleTiming(schedule, { nextRunAt })
    }

    const label = schedule.preset ?? cronExpr
    log.info('cron.registered', { projectId, kind, schedule: label, timezone })
    return true
  }

  /** Calendar schedules are checked at most once a minute so long intervals
   * never exceed Node's timeout limit and a delayed event loop cannot fire an
   * old occurrence twice. The row's nextRunAt is a persistent claim token. */
  private registerCalendarTask(
    schedule: typeof schedules.$inferSelect,
    recurrence: CalendarRecurrence,
    options: { preserveNextRunAt?: boolean },
  ): void {
    const { id: scheduleId, projectId, timezone } = schedule
    const kind = schedule.kind as SchedulableRunKind
    const key = taskKey(projectId, kind)
    const table = scheduleTableForKind(kind)
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const task: SchedulerTask = {
      stop: () => { stopped = true; if (timer) clearTimeout(timer) },
      destroy: () => { stopped = true; if (timer) clearTimeout(timer) },
    }
    const arm = (nextRunAt: string | null | undefined) => {
      if (stopped) return
      const dueMs = nextRunAt ? Date.parse(nextRunAt) : Number.NaN
      // Re-evaluate at the exact due instant, while retaining a one-minute
      // upper bound for a changed row or a delayed/failed occurrence.
      const delay = Number.isFinite(dueMs) && dueMs > Date.now()
        ? Math.min(60_000, Math.max(1, dueMs - Date.now()))
        : 60_000
      timer = setTimeout(tick, delay)
    }
    const tick = () => {
      if (stopped) return
      const current = this.db.select().from(table).where(eq(table.id, scheduleId)).get()
      if (!current || !isScheduleEnabled(current) || !scheduleRecurrence(current)) {
        this.remove(projectId, kind)
        return
      }
      const now = new Date()
      // As at boot, only a time as the scheduler writes it is a due time.
      let nextRunAt = storedRunAt(current.nextRunAt)
      if (!nextRunAt) {
        nextRunAt = nextRunFromSchedule({ cronExpr: current.cronExpr, timezone: current.timezone, recurrence: scheduleRecurrence(current) }, now)
        if (nextRunAt) this.updateScheduleTiming(current, { nextRunAt })
      }
      if (nextRunAt && Date.parse(nextRunAt) <= now.getTime()) {
        if (claimsOnAdmission(kind)) {
          this.triggerRun(scheduleId, projectId, kind, current)
        } else if (this.claimCalendarOccurrence(current, nextRunAt, now)) {
          this.triggerRun(scheduleId, projectId, kind)
        }
      }
      arm(this.db.select({ nextRunAt: table.nextRunAt }).from(table).where(eq(table.id, scheduleId)).get()?.nextRunAt)
    }

    this.tasks.set(key, task)
    let registeredNextRunAt = schedule.nextRunAt
    if (!options.preserveNextRunAt || !registeredNextRunAt) {
      registeredNextRunAt = nextRunFromSchedule({ cronExpr: schedule.cronExpr, timezone, recurrence }, new Date())
      if (registeredNextRunAt) this.updateScheduleTiming(schedule, { nextRunAt: registeredNextRunAt })
    }
    // Startup owns catch-up below. An overdue row retries in one minute; a
    // future row arms precisely at its due wall-clock instant.
    if (options.preserveNextRunAt) arm(registeredNextRunAt)
    else timer = setTimeout(tick, 0)
    log.info('calendar.registered', { projectId, kind, recurrence, timezone })
  }

  /** Atomically advance a due callback-only calendar occurrence before dispatch. */
  private claimCalendarOccurrence(schedule: typeof schedules.$inferSelect, dueAt: string, now: Date): boolean {
    return this.db.transaction((tx) => {
      const current = tx.select().from(schedules).where(eq(schedules.id, schedule.id)).get()
      if (!current || !current.enabled || current.updatedAt !== schedule.updatedAt || current.nextRunAt !== dueAt) return false
      const recurrence = scheduleRecurrence(current)
      if (!recurrence) return false
      const nextRunAt = nextRunFromSchedule({ cronExpr: current.cronExpr, timezone: current.timezone, recurrence }, now)
      if (!nextRunAt) return false
      const result = tx.update(schedules).set({
        nextRunAt,
        updatedAt: nextScheduleUpdatedAt(current.updatedAt),
      }).where(and(
        eq(schedules.id, current.id),
        eq(schedules.enabled, true),
        eq(schedules.nextRunAt, dueAt),
        eq(schedules.updatedAt, schedule.updatedAt),
      )).run()
      return result.changes === 1
    })
  }

  /** A rolled-back scheduler sees nextRunAt but cannot read receipts. Claim
   * coincident timers together before any callback can leave the process. */
  private fireRefreshSlot(
    current: Timer, next: string, occurrence: string, now: string, live: boolean,
    project: Pick<typeof projects.$inferSelect, 'name' | 'canonicalDomain'>,
  ): SlotOutcome {
    const { projectId } = current
    const bundle = SchedulableRunKinds['data-refresh']
    const handoffs: Array<() => void> = []
    const admitted = this.db.transaction((tx) => {
      const instant = new Date(occurrence)
      const predictions = new Map<Timer, string>()
      const peers = tx.select().from(allSchedules).where(and(
        eq(allSchedules.projectId, projectId), lte(allSchedules.nextRunAt, occurrence),
      )).all().filter(row => {
        if (row.kind === current.kind || !refreshSchedule(row.kind) || !isScheduleEnabled(row)) return false
        if (row.recurrence) return row.nextRunAt === occurrence && !!scheduleRecurrence(row)
        // At boot, later rows may not be registered yet. Catch up the stored slot only.
        if (!live) return row.nextRunAt === occurrence && reconciledRunAt(row) === occurrence && schedulerRunsCron(row.cronExpr, row.timezone)
        // A missed tick can leave an older token. Conversely cron-parser can
        // predict a day-of-month OR weekday that node-cron won't actually fire.
        const task = this.tasks.get(taskKey(projectId, row.kind as SchedulableRunKind))
        // A wall-clock match alone accepts both copies of a repeated hour.
        if (task?.match?.(instant) && (row.timezone === 'UTC'
          || nextRunFromCron(row.cronExpr, row.timezone, new Date(instant.getTime() - 1)) === occurrence)) return true
        if (task?.match && row.nextRunAt === occurrence) {
          // Advance just one prediction. A later valid tick may already be
          // waiting for its spread delay when this callback runs.
          const following = nextRunFromCron(row.cronExpr, row.timezone, instant)
          if (following) predictions.set(row, following)
        }
        return false
      })
      const timers = current.kind === bundle || peers.some(row => row.kind === bundle) ? [current, ...peers] : [current]
      const slots = []
      for (const row of timers) {
        const gbp = row.kind === SchedulableRunKinds['gbp-sync']
        const ads = row.kind === SchedulableRunKinds['ads-sync']
        const direct = gbp ? this.callbacks.onGbpSyncRequested : ads ? this.callbacks.onAdsSyncRequested : undefined
        if (gbp || ads ? !direct : !this.callbacks.onDataRefreshRequested) return slotFailed(OutcomeReasonCodes.UNSUPPORTED)
        const following = row !== current && live && !row.recurrence ? nextRunFromCron(row.cronExpr, row.timezone, instant) : null
        const nextRunAt = row === current ? next : following ?? nextRunFromSchedule(row)
        if (!nextRunAt) continue
        const updatedAt = nextScheduleUpdatedAt(row.updatedAt)
        slots.push({ row, table: scheduleTableForRow(row), direct, advanced: { ...row, lastRunAt: now, nextRunAt, updatedAt } })
      }

      for (const { row, table, advanced } of slots) {
        const claim = tx.update(table).set({
          nextRunAt: advanced.nextRunAt, updatedAt: advanced.updatedAt, calendarDispatch: row.recurrence ? null : row.calendarDispatch,
        }).where(and(
          eq(table.id, row.id), eq(table.projectId, projectId), eq(table.kind, row.kind),
          eq(table.updatedAt, row.updatedAt), eq(table.enabled, row.enabled),
          row.integrationEnabled === null ? isNull(table.integrationEnabled) : eq(table.integrationEnabled, row.integrationEnabled),
          row.nextRunAt === null ? isNull(table.nextRunAt) : eq(table.nextRunAt, row.nextRunAt),
        )).run()
        if (claim.changes) continue
        if (row === current) return slotSkipped(OutcomeReasonCodes.NOT_DUE)
        throw new Error('Refresh schedule changed during admission')
      }

      // Retire false predictions before an older server can catch them up.
      // No occurrence fired, so keep the owner's version and pending work.
      for (const [row, nextRunAt] of predictions) {
        const table = scheduleTableForRow(row)
        tx.update(table).set({ nextRunAt }).where(and(eq(table.id, row.id), eq(table.updatedAt, row.updatedAt))).run()
      }

      // A legacy GBP/Ads pair normally shares the bundle. At the same instant
      // reserve the dedicated run first, including its calendar recovery key.
      let wake = false
      slots.sort((a, b) => Number(a.row.kind === bundle) - Number(b.row.kind === bundle))
      for (const { row, table, advanced, direct } of slots) {
        const runId = direct ? crypto.randomUUID() : undefined
        if (!reserveRefreshes(tx, advanced, project.canonicalDomain, occurrence, row.updatedAt, this.callbacks.getRefreshRevision, runId)) continue
        tx.update(table).set({
          lastRunAt: now, lastRefreshReservedAt: now,
          calendarDispatch: row.kind === SchedulableRunKinds['gbp-sync'] && row.recurrence && runId
            ? this.gbpDispatchKey(advanced, runId, project.canonicalDomain)
            : row.recurrence ? null : now,
        }).where(eq(table.id, row.id)).run()
        if (direct && runId) {
          const kind = row.kind === SchedulableRunKinds['gbp-sync'] ? RunKinds['gbp-sync'] : RunKinds['ads-sync']
          handoffs.push(() => {
            try { direct(runId, projectId) } catch (err) {
              this.failUnstartedSync(runId, projectId, kind, err)
              throw err
            }
          })
        } else wake = true
      }
      if (wake) handoffs.push(() => this.callbacks.onDataRefreshRequested?.(project.name))
      return handoffs.length ? SLOT_FIRED : slotSkipped(OutcomeReasonCodes.OPERATION_IN_PROGRESS)
    })
    let outcome = admitted
    for (const dispatch of handoffs) {
      try { dispatch() } catch (err) {
        log.error('refresh.dispatch-failed', { projectId, error: describeError(err) })
        outcome = { status: OutcomeStatuses.failed, ...outcomeFailure(err) }
      }
    }
    return outcome
  }

  /** Fire one slot and report a `schedules.slot` outcome; a catch-up slot at boot is triggered by `startup`. */
  private triggerRun(
    scheduleId: string,
    projectId: string,
    kind: SchedulableRunKind,
    calendar?: CalendarSlot,
    trigger: OutcomeTrigger = OutcomeTriggers.scheduled,
    tick?: Date,
  ): void {
    const slot = this.fireSlot(scheduleId, projectId, kind, trigger, calendar, tick)
    const sampled = this.sampleSlot(`${slot.status}:${slot.reasonCode ?? ''}`)
    if (!sampled.send) return
    trackFeatureCompleted({
      feature: 'schedules',
      operation: 'slot',
      trigger,
      surface: OutcomeSurfaces.system,
      ...slot,
      ...(sampled.droppedBefore ? { droppedBefore: sampled.droppedBefore } : {}),
    })
  }

  private fireSlot(scheduleId: string, projectId: string, kind: SchedulableRunKind, trigger: OutcomeTrigger, calendar?: CalendarSlot, tick?: Date): SlotOutcome {
    try {
      const now = new Date().toISOString()
      const table = scheduleTableForKind(kind)
      const currentSchedule = this.db.select().from(table).where(eq(table.id, scheduleId)).get()
      if (currentSchedule && (currentSchedule.projectId !== projectId || currentSchedule.kind !== kind
        || !schedulableRunKindSchema.safeParse(kind).success)) return slotSkipped(OutcomeReasonCodes.NOT_DUE)
      if (!currentSchedule || !isScheduleEnabled(currentSchedule)) {
        log.warn('schedule.stale', { scheduleId, projectId, kind, msg: 'schedule no longer exists or is disabled' })
        this.remove(projectId, kind)
        return slotSkipped(currentSchedule ? OutcomeReasonCodes.NOT_DUE : OutcomeReasonCodes.NOT_FOUND)
      }

      const recurrence = scheduleRecurrence(currentSchedule)
      const claimedOccurrence = calendar?.nextRunAt
      if (calendar && (!recurrence || !claimedOccurrence || currentSchedule.nextRunAt !== claimedOccurrence || currentSchedule.updatedAt !== calendar.updatedAt)) {
        log.info('calendar.stale-claim', { projectId, scheduleId, kind })
        return slotSkipped(OutcomeReasonCodes.NOT_DUE)
      }
      // A delayed refresh may have crossed the next tick while waiting.
      const following = tick && refreshSchedule(kind) ? nextRunFromCron(currentSchedule.cronExpr, currentSchedule.timezone, tick) : null
      const nextRunAt = following ?? nextRunFromSchedule({
        cronExpr: currentSchedule.cronExpr,
        timezone: currentSchedule.timezone,
        recurrence,
      })

      // Check if project still exists
      const project = this.db.select().from(projects).where(eq(projects.id, projectId)).get()
      if (!project) {
        log.error('project.not-found', { projectId, kind, msg: 'skipping scheduled run' })
        this.remove(projectId, kind)
        return slotSkipped(OutcomeReasonCodes.NOT_FOUND)
      }

      if (kind === SchedulableRunKinds['traffic-sync']) {
        // Traffic-sync schedules dispatch through the existing
        // POST /traffic/sources/:id/sync flow via the host-injected callback.
        // The endpoint handles run-row creation, dedupe, and rollup writes —
        // the scheduler only needs to fire the trigger.
        const sourceId = currentSchedule.sourceId
        if (!sourceId) {
          log.warn('traffic-sync.missing-source', { scheduleId, projectId })
          return slotFailed(OutcomeReasonCodes.VALIDATION)
        }
        if (!this.callbacks.onTrafficSyncRequested) {
          log.warn('traffic-sync.no-callback', { scheduleId, projectId, msg: 'host did not register onTrafficSyncRequested' })
          return slotFailed(OutcomeReasonCodes.UNSUPPORTED)
        }
        this.updateScheduleTiming(currentSchedule, {
          lastRunAt: now,
          nextRunAt,
        })
        log.info('traffic-sync.triggered', { projectName: project.name, sourceId })
        this.callbacks.onTrafficSyncRequested(project.name, sourceId)
        return SLOT_FIRED
      }

      if (refreshSchedule(kind)) {
        // A live tick is its own occurrence, so compare the stored slot with
        // the tick alone: a timer can wake a moment early, and the wall clock
        // can step back while a spread delay waits. The tick also stands in
        // for a stored value that is not a time; the claim below replaces it.
        const dueAt = storedRunAt(currentSchedule.nextRunAt) ?? tick?.toISOString() ?? now
        if (!nextRunAt || (recurrence && !claimedOccurrence) || !(Date.parse(dueAt) <= (tick?.getTime() ?? Date.now()))) {
          return slotSkipped(OutcomeReasonCodes.NOT_DUE)
        }
        // A delayed live cron callback uses its tick, even if the stored CAS
        // token is still an earlier occurrence missed while the server ran.
        return this.fireRefreshSlot(currentSchedule, nextRunAt, tick?.toISOString() ?? dueAt, now, trigger === OutcomeTriggers.scheduled, project)
      }

      if (kind === SchedulableRunKinds['seo-sync']) {
        // Paid SEO refresh. The host admits one refresh per saved profile and
        // each admitted refresh owns its run row, so the scheduler creates none.
        if (!this.callbacks.onSeoSyncRequested) {
          log.warn('seo-sync.no-callback', { scheduleId, projectId, msg: 'host did not register onSeoSyncRequested' })
          return slotFailed(OutcomeReasonCodes.UNSUPPORTED)
        }
        // A refresh still in flight (including one waiting on an operator to
        // reconcile an ambiguous paid response) must not be stacked on.
        const activeSeoRun = this.db
          .select({ id: runs.id })
          .from(runs)
          .where(and(
            eq(runs.projectId, projectId),
            eq(runs.kind, RunKinds['seo-sync']),
            inArray(runs.status, [RunStatuses.queued, RunStatuses.running]),
          ))
          .get()
        if (activeSeoRun) {
          log.info('seo-sync.skipped-active', { projectName: project.name, activeRunId: activeSeoRun.id })
          this.updateScheduleTiming(currentSchedule, { nextRunAt })
          return slotSkipped(OutcomeReasonCodes.OPERATION_IN_PROGRESS)
        }
        this.updateScheduleTiming(currentSchedule, {
          lastRunAt: now,
          nextRunAt,
        })
        log.info('seo-sync.triggered', { projectName: project.name })
        this.callbacks.onSeoSyncRequested({ scheduleId, projectId, occurrence: now.slice(0, 16) })
        return SLOT_FIRED
      }

      if (kind === SchedulableRunKinds.doctor) {
        // Health checks read existing state and emit at most one notification;
        // they create no run row, so the schedule row itself is the only thing
        // that advances here.
        if (!this.callbacks.onDoctorRequested) {
          log.warn('doctor.no-callback', { scheduleId, projectId, msg: 'host did not register onDoctorRequested' })
          return slotFailed(OutcomeReasonCodes.UNSUPPORTED)
        }
        this.updateScheduleTiming(currentSchedule, {
          lastRunAt: now,
          nextRunAt,
        })
        log.info('doctor.triggered', { projectName: project.name })
        this.callbacks.onDoctorRequested(project.name)
        return SLOT_FIRED
      }

      if (kind === SchedulableRunKinds['backlinks-sync']) {
        // Backlinks-sync re-probes Common Crawl and runs the workspace-level
        // release sync when a newer rolling window is published. The sync is
        // workspace-global (no per-project run row); the host owns the
        // probe + de-dupe gate + trigger. Skip without side effects if the
        // host never registered the callback.
        if (!this.callbacks.onBacklinksSyncRequested) {
          log.warn('backlinks-sync.no-callback', { scheduleId, projectId, msg: 'host did not register onBacklinksSyncRequested' })
          return slotFailed(OutcomeReasonCodes.UNSUPPORTED)
        }
        this.updateScheduleTiming(currentSchedule, {
          lastRunAt: now,
          nextRunAt,
        })
        log.info('backlinks-sync.triggered', { projectName: project.name })
        this.callbacks.onBacklinksSyncRequested(project.name)
        return SLOT_FIRED
      }

      if (kind === SchedulableRunKinds['site-audit']) {
        // Agent Readiness: crawl root, sitemap, and linked pages. Like
        // gbp-sync, the scheduler creates the run row and hands the host a
        // runId. A full-site crawl can run for minutes, so skip (without
        // orphaning a run row) when one is already queued/running.
        if (!this.callbacks.onSiteAuditRequested) {
          log.warn('site-audit.no-callback', { scheduleId, projectId, msg: 'host did not register onSiteAuditRequested' })
          return slotFailed(OutcomeReasonCodes.UNSUPPORTED)
        }
        const active = this.db
          .select({ id: runs.id })
          .from(runs)
          .where(and(
            eq(runs.projectId, projectId),
            eq(runs.kind, RunKinds['site-audit']),
            inArray(runs.status, [RunStatuses.queued, RunStatuses.running]),
          ))
          .get()
        if (active) {
          log.info('site-audit.skipped-active', { projectName: project.name, activeRunId: active.id })
          this.updateScheduleTiming(currentSchedule, { nextRunAt })
          return slotSkipped(OutcomeReasonCodes.OPERATION_IN_PROGRESS)
        }
        const runId = crypto.randomUUID()
        // The project's saved budget, else the full site; the crawl still ends
        // when it runs out of pages to fetch. The schedule decides the checks,
        // so a weekly deep scan includes dead links and location checks.
        const checks = siteAuditScheduleChecks(currentSchedule.siteAuditChecks)
        // The saved sites, less any domain the project no longer owns.
        const savedSites = resolveSiteAuditDomains(project, project.siteAuditDomains).domains
        const effectiveRequest = normalizeSiteAuditRunRequest({ ...checks, expectedMainDomain: project.canonicalDomain }, project.siteAuditMaxPages, savedSites)
        this.db.transaction((tx) => {
          tx.insert(runs).values({
            id: runId,
            projectId,
            kind: RunKinds['site-audit'],
            status: RunStatuses.queued,
            trigger: RunTriggers.scheduled,
            createdAt: now,
          }).run()
          tx.insert(siteCrawlRunRequests).values({
            runId,
            projectId,
            identityKey: siteAuditRequestIdentity(effectiveRequest),
            effectiveOptions: effectiveRequest,
            createdAt: now,
          }).run()
        })
        this.updateScheduleTiming(currentSchedule, {
          lastRunAt: now,
          nextRunAt,
        })
        log.info('site-audit.triggered', { runId, projectName: project.name })
        this.callbacks.onSiteAuditRequested(runId, projectId, {
          maxPages: effectiveRequest.maxPages,
          checkDeadLinks: effectiveRequest.checkDeadLinks,
          includeGeo: effectiveRequest.includeGeo,
          includeAgentSkills: effectiveRequest.includeAgentSkills,
          sites: effectiveRequest.sites,
        })
        return SLOT_FIRED
      }

      // answer-visibility (default) — original flow.
      const projectLocations = project.locations
      let resolvedLocation: LocationContext | undefined
      if (project.defaultLocation) {
        const loc = projectLocations.find(l => l.label === project.defaultLocation)
        if (!loc) {
          log.warn('default-location.stale', { scheduleId, projectId, label: project.defaultLocation })
          return slotFailed(OutcomeReasonCodes.VALIDATION)
        }
        resolvedLocation = loc
      }
      const locationLabel = resolvedLocation?.label ?? null

      // Resolve providers before queuing: a plan-aware run records what it
      // expects to produce, and a schedule that pins its own providers expects
      // those, not the project's whole list.
      const scheduleProviders = currentSchedule.providers
      const providers = scheduleProviders.length > 0 ? scheduleProviders : undefined

      // A recurrence is invalid only if a legacy/corrupt row bypassed the
      // route validator; never consume its due slot by claiming a null next.
      if (claimedOccurrence && recurrence && !nextRunAt) {
        log.error('calendar.invalid', { projectId, kind, scheduleId })
        return slotFailed(OutcomeReasonCodes.VALIDATION)
      }

      const queueResult = queueRunIfProjectIdle(this.db, {
        createdAt: now,
        kind: 'answer-visibility',
        projectId,
        trigger: 'scheduled',
        location: locationLabel,
        providers,
        runnableProviders: this.callbacks.getRunnableProviderNames?.(),
        routeFamilies: this.callbacks.getProviderRouteFamilies?.(),
        providerModels: this.callbacks.getEffectiveProviderModels?.(),
        batchEligibleProviders: this.callbacks.getBatchEligibleProviderNames?.() ?? null,
        // A skipped slot is otherwise invisible: no run row, nothing in the
        // dashboard. One audit row per refusal keeps it in the history.
        auditRefusal: { actor: 'scheduler', entityType: 'schedule', entityId: currentSchedule.id },
        ...(claimedOccurrence && recurrence && currentSchedule.nextRunAt === claimedOccurrence ? {
          scheduleClaim: {
            scheduleId: currentSchedule.id,
            dueAt: claimedOccurrence,
            expectedUpdatedAt: currentSchedule.updatedAt,
            nextRunAt: nextRunAt!,
          },
        } : {}),
      })

      if (queueResult.conflict) {
        if (queueResult.scheduleClaimed === false) {
          log.info('calendar.skipped-claimed', { projectName: project.name, scheduleId: currentSchedule.id })
          return slotSkipped(OutcomeReasonCodes.NOT_DUE)
        }
        // A run waiting on a provider batch stays `running` until the batch
        // ends or its deadline passes. Sweeps never overlap, so this one is
        // skipped; the reason says it is waiting, not hung.
        const batchPending = hasOutstandingProviderBatch(this.db, queueResult.activeRunId)
        log.info('run.skipped-active', {
          projectName: project.name,
          activeRunId: queueResult.activeRunId,
          ...(batchPending ? { reason: 'batch-pending' } : {}),
        })
        if (!claimedOccurrence) this.updateScheduleTiming(currentSchedule, { nextRunAt })
        return slotSkipped(OutcomeReasonCodes.OPERATION_IN_PROGRESS)
      }
      if (queueResult.refused) {
        // Every provider failed the project's recent runs on its account. Skip
        // the slot (the queue already spent a calendar slot). A slot after
        // `retryAfter`, or after a provider settings change, runs again. The
        // first skipped slot of a refusal wrote its `run.refused` audit row
        // and reports it; later slots until a run is let through repeat it.
        log.warn('run.skipped-providers-failing', {
          projectName: project.name,
          scheduleId: currentSchedule.id,
          ...queueResult.refused,
        })
        if (queueResult.refusalRecorded) {
          trackEvent('run.aborted', buildRunRefusedProps({
            providers: queueResult.refused.providers,
            trigger: RunTriggers.scheduled,
            canonicalDomain: project.canonicalDomain,
            location: locationLabel,
          }), { errorCode: 'PROVIDERS_FAILING' })
        }
        if (!claimedOccurrence) this.updateScheduleTiming(currentSchedule, { nextRunAt })
        return slotSkipped(OutcomeReasonCodes.GATE_REFUSED)
      }

      const runId = queueResult.runId
      for (const [provider, reason] of Object.entries(queueResult.dispatch.ineligible)) {
        if (!reason) continue
        log.warn('run.dispatch-sync-fallback', {
          runId,
          projectName: project.name,
          provider,
          reason,
          message: `${provider} is set to batch for this project but runs sync on this sweep: ${describeBatchIneligibility(provider, reason)}`,
        })
      }
      this.updateScheduleTiming(currentSchedule, claimedOccurrence ? {
        lastRunAt: now,
      } : {
        lastRunAt: now,
        nextRunAt,
      })

      log.info('run.triggered', {
        runId,
        projectName: project.name,
        providers: providers ?? 'all',
        ...(Object.keys(queueResult.skippedProviders).length > 0 ? { skippedProviders: queueResult.skippedProviders } : {}),
      })
      this.callbacks.onRunCreated(runId, projectId, providers, resolvedLocation)
      return SLOT_FIRED
    } catch (err: unknown) {
      log.error('trigger.error', { scheduleId, projectId, kind, error: describeError(err) })
      return { status: OutcomeStatuses.failed, ...outcomeFailure(err) }
    }
  }
}
