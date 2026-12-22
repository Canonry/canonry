import { and, desc, eq, sql } from 'drizzle-orm'
import {
  CheckStatuses,
  SchedulableRunKinds,
  TrafficSourceStatuses,
  TrafficSourceTypes,
  calendarRecurrenceSchema,
  hasOwnCause,
  isScheduleEnabled,
  shellQuote,
  type CheckScheduleOff,
  type CheckStatus,
  type RefreshKind,
  type SchedulableRunKind,
} from '@canonry/canonry-contracts'
import { allSchedules, auditLog } from '@canonry/canonry-db'
import { TRAFFIC_SYNC_CRON, isValidTimezone, nextRunFromSchedule, schedulerRunsCron, validateCron } from '../../schedule-utils.js'
import { isCloudflareDirectPush } from '../../traffic-recording.js'
import type { CheckOutput, DoctorContext, ProjectInfo } from '../types.js'

/**
 * WHAT A STORED SCHEDULE MEANS TO A CHECK
 *
 * `sync-schedules.ts` grades the schedules themselves. The checks that grade
 * the data's age ask here whether a person turned off the schedule that feeds
 * it. If so the data is old because they chose that, and the finding stands
 * aside until the schedule is back on.
 *
 * Each check asks for its own data instead of declaring `supersededBy`: the
 * runner's rule needs a FAILING cause and keeps the symptom open under it,
 * while a schedule turned off on purpose is no failure and leaves nothing
 * open. It also works when a filter leaves the schedule checks out, and it
 * tells GA4 from Search Console, which share one `data-refresh.schedule`
 * result.
 *
 * Stored state only: no provider call, no scheduler call. This module imports
 * no other check, so any check can import it.
 */

export type ScheduleRow = typeof allSchedules.$inferSelect

/** What these rules read of a traffic source. Both a stored row and a check's probe carry it. */
interface TrafficSourceFacts {
  id: string
  displayName: string
  sourceType: string
  status: string
  lastSyncedAt: string | null
  configJson: Record<string, unknown>
}

export function projectSchedule(ctx: DoctorContext, projectId: string, kind: SchedulableRunKind): ScheduleRow | undefined {
  // One schedule per (project, kind) in each of the two tables this view reads, and a kind lives in only one.
  return ctx.db.select().from(allSchedules)
    .where(and(eq(allSchedules.projectId, projectId), eq(allSchedules.kind, kind)))
    .get()
}

/** The kinds a project has a schedule for, and whether each is on. Only these columns: a corrupt recurrence on any row would throw here. */
export function storedSchedules(ctx: DoctorContext, projectId: string): ReadonlyMap<string, boolean> {
  return new Map(ctx.db
    .select({ kind: allSchedules.kind, enabled: allSchedules.enabled, integrationEnabled: allSchedules.integrationEnabled })
    .from(allSchedules).where(eq(allSchedules.projectId, projectId)).all()
    .map(row => [row.kind, isScheduleEnabled(row)]))
}

/**
 * The schedule, for a check that has a finding to set aside. A corrupt row
 * throws as it is read, for the schedule route too, so nobody can turn it on or
 * off and it explains nothing: the finding is reported, not a crash. The check
 * that grades the schedule itself reports the row.
 */
function readableSchedule(ctx: DoctorContext, projectId: string, kind: SchedulableRunKind): ScheduleRow | undefined {
  try {
    return projectSchedule(ctx, projectId, kind)
  } catch {
    return undefined
  }
}

/**
 * Whether the scheduler ever fires this schedule (packages/canonry/src/scheduler.ts):
 * a calendar recurrence the strict schema parses, with a next date (it registers
 * a calendar with none, but never fires it), or a cron `schedulerRunsCron`
 * accepts. `schedule-cron-scheduler-parity.test.ts` holds the two reads together.
 */
export function everRuns(schedule: ScheduleRow): boolean {
  if (schedule.recurrence) return calendarRecurrence(schedule) !== null && nextRunFromSchedule(schedule) !== null
  return schedulerRunsCron(schedule.cronExpr, schedule.timezone)
}

/** A calendar schedule's recurrence, or null for a cron schedule or a corrupt row. */
export function calendarRecurrence(schedule: ScheduleRow) {
  return calendarRecurrenceSchema.safeParse(schedule.recurrence).data ?? null
}

/** Pushed by a Cloudflare Worker, or imported from access logs: nothing for a schedule to pull. */
export function pullsOnSchedule(source: Pick<TrafficSourceFacts, 'sourceType' | 'configJson'>): boolean {
  return !isCloudflareDirectPush(source) && source.sourceType !== TrafficSourceTypes['generic-log']
}

/**
 * The sources that record the project's traffic: the connected one, or else
 * the ones whose last sync failed, which keep that role until another source
 * connects. This is the rule the sync route enforces ("Traffic source must be
 * active before it can sync"), so a failed source beside a connected one is
 * left out: it cannot sync, scheduled or not.
 */
export function recordingSources<T extends Pick<TrafficSourceFacts, 'status'>>(sources: readonly T[]): T[] {
  const connected = sources.filter(source => source.status === TrafficSourceStatuses.connected)
  if (connected.length > 0) return connected
  return sources.filter(source => source.status === TrafficSourceStatuses.error)
}

/** What it means for a source that no schedule syncs it. */
export function stops(source: Pick<TrafficSourceFacts, 'lastSyncedAt'>): string {
  return source.lastSyncedAt ? 'its traffic stops at its last sync' : 'it will not sync on its own'
}

/**
 * A running cron schedule's cron, shell-quoted as one word, when the schedule
 * route would save it again. node-cron runs some crons `validateCron` refuses
 * (`0 0 * * MON`), which a row an older version saved can hold.
 */
function keptCron(schedule: ScheduleRow): string | null {
  const cron = schedule.cronExpr.trim().split(/\s+/).join(' ')
  return validateCron(cron) ? shellQuote(cron) : null
}

/**
 * Whether `schedule enable` turns this schedule back on. It resends the stored
 * timing and zone, and the route saves them only when the scheduler runs them
 * and, for a cron, `validateCron` reads it. A row an older version saved can
 * fail either: `5/15 * * * *` or `0 0 * * MON`.
 */
function enableResavesTiming(schedule: ScheduleRow): boolean {
  if (!everRuns(schedule)) return false
  return schedule.recurrence !== null || schedule.preset !== null || keptCron(schedule) !== null
}

/**
 * Whether `schedule disable` saves a schedule that is already off again, which
 * is how a person confirms a pause a connect moved. The route keeps a stored
 * cron it cannot read while the schedule stays off, but refuses an unknown
 * zone and a calendar it cannot read.
 */
export function disableResaves(schedule: ScheduleRow): boolean {
  return isValidTimezone(schedule.timezone) && (!schedule.recurrence || calendarRecurrence(schedule) !== null)
}

/**
 * The flag a printed `schedule set` needs for a row stored in a zone the
 * route refuses. The CLI resends the stored zone of any setting a command
 * leaves out, so without it the fix is refused as an invalid timezone.
 */
export function unknownZoneFlag(schedule: ScheduleRow | undefined): string {
  return schedule && !isValidTimezone(schedule.timezone) ? ' --timezone=UTC' : ''
}

/**
 * The command that binds the traffic-sync schedule to `source`, keeping the
 * timing of a schedule that runs but points elsewhere. Every flag is written
 * out in full so the remediation guard checks it. The zone goes after `=`:
 * the CLI reads `--timezone -03:00` as a flag with no value.
 */
export function trafficSyncCommand(projectName: string, source: Pick<TrafficSourceFacts, 'id'>, schedule?: ScheduleRow): string {
  const project = shellQuote(projectName)
  const id = shellQuote(source.id)
  if (schedule && everRuns(schedule)) {
    const zone = schedule.timezone === 'UTC' ? null : shellQuote(schedule.timezone)
    // The recurrence schema admits only digits, dashes and a colon in these values.
    const recurrence = calendarRecurrence(schedule)
    if (recurrence) {
      return zone
        ? `canonry schedule set ${project} --kind traffic-sync --source ${id} --every-days ${recurrence.everyDays} --start-date ${recurrence.startDate} --at ${recurrence.time} --timezone=${zone}`
        : `canonry schedule set ${project} --kind traffic-sync --source ${id} --every-days ${recurrence.everyDays} --start-date ${recurrence.startDate} --at ${recurrence.time}`
    }
    const cron = keptCron(schedule)
    if (cron) {
      return zone
        ? `canonry schedule set ${project} --kind traffic-sync --source ${id} --cron ${cron} --timezone=${zone}`
        : `canonry schedule set ${project} --kind traffic-sync --source ${id} --cron ${cron}`
    }
  }
  return `canonry schedule set ${project} --kind traffic-sync --source ${id} --cron "${TRAFFIC_SYNC_CRON}"${unknownZoneFlag(schedule)}`
}

const NOT_RESAVED = 'because its stored one cannot be saved again'

/** How to turn a stored traffic-sync schedule back on. */
export function turnTrafficSyncOn(project: ProjectInfo, source: Pick<TrafficSourceFacts, 'id'>, schedule: ScheduleRow): string {
  return enableResavesTiming(schedule)
    ? `To turn it back on: \`canonry schedule enable ${shellQuote(project.name)} --kind traffic-sync\`.`
    // `schedule set` turns a traffic-sync schedule back on.
    : `To turn it back on, give it a new timing, ${NOT_RESAVED}: \`${trafficSyncCommand(project.name, source, schedule)}\`.`
}

/** How to turn a stored refresh schedule back on: the combined one, or one job's own. */
export function turnRefreshOn(project: ProjectInfo, schedule: ScheduleRow): string {
  const enable = `canonry schedule enable ${shellQuote(project.name)} --kind ${schedule.kind}`
  return enableResavesTiming(schedule)
    ? `To turn it back on: \`${enable}\`.`
    // `schedule set` keeps a paused refresh schedule paused.
    : `To turn it back on, first give it a new timing, ${NOT_RESAVED}: \`canonry schedule set ${shellQuote(project.name)} --kind ${schedule.kind} --preset daily${unknownZoneFlag(schedule)}\`. Then: \`${enable}\`.`
}

/**
 * Whether a schedule that is off was turned off for the source it now syncs.
 * Only a save by a person turns one off, but a connect moves a stored
 * traffic-sync schedule to its new source and leaves it off, and that pause was
 * a choice about the source before. `savedFor` is the source the last save
 * named. Without one, nothing says the schedule moved.
 */
export function pausedFor(enabled: boolean, savedFor: string | null, source: string): boolean {
  return !enabled && (savedFor === null || savedFor === source)
}

/**
 * The source named by the last save of the project's traffic-sync schedule.
 * Every save writes an audit entry with the source it named, in the same
 * transaction, and `PUT /schedule` is the only write that can turn the
 * schedule off. A connect that moves the schedule writes no entry. So while it
 * is off, this is the source it was turned off for. Removing a schedule writes
 * an entry too, but leaves none to ask about.
 */
export function savedTrafficSource(ctx: DoctorContext, projectId: string): string | null {
  const diff = sql`CASE WHEN json_valid(${auditLog.diff}) THEN ${auditLog.diff} ELSE '{}' END`
  return ctx.db.select({ sourceId: sql<string | null>`json_extract(${diff}, '$.sourceId')` }).from(auditLog)
    .where(and(
      eq(auditLog.projectId, projectId),
      eq(auditLog.entityType, 'schedule'),
      sql`json_extract(${diff}, '$.kind') = ${SchedulableRunKinds['traffic-sync']}`,
    ))
    // Insertion order settles two saves in one millisecond.
    .orderBy(desc(auditLog.createdAt), desc(sql`${auditLog}.rowid`))
    .limit(1).get()?.sourceId ?? null
}

/**
 * Which stored schedule runs a refresh job (`refresh-queue.ts`): its own while
 * that is on, else the combined data refresh, which takes back a job whose own
 * schedule is off. With no combined one stored, a job's own schedule still
 * decides when it is off: somebody turned that job off.
 */
export function feedingSchedule(ownStored: boolean, ownOn: boolean, combinedStored: boolean): 'own' | 'combined' | 'none' {
  if (ownStored && ownOn) return 'own'
  if (combinedStored) return 'combined'
  return ownStored ? 'own' : 'none'
}

/**
 * Whether a data check's result stands aside while a person has the schedule
 * that feeds the data turned off: any problem it reports except one with its
 * own cause. A recorded traffic gap is one, and no schedule fills it.
 */
export function standsAside(status: CheckStatus, ownCause: boolean): boolean {
  return !ownCause && (status === CheckStatuses.warn || status === CheckStatuses.fail)
}

/** `details.scheduleOff`, which tells a health alert that nobody fixed what stopped being reported. */
export function scheduleOffDetails(kind: SchedulableRunKind, finding?: CheckOutput): { scheduleOff: CheckScheduleOff } {
  return { scheduleOff: { kind, ...(finding ? { finding: { status: finding.status, code: finding.code } } : {}) } }
}

/**
 * What a data check reports while a person has the schedule that feeds it
 * turned off. Skipped, so it never alerts, and not `urgent`: they already know
 * the data stops here. The finding stays in `details`.
 */
function setAside(code: string, finding: CheckOutput, off: { kind: SchedulableRunKind; reason: string; turnOn: string }): CheckOutput {
  return {
    status: CheckStatuses.skipped,
    code,
    summary: off.reason,
    remediation: off.turnOn,
    details: { ...finding.details, ...scheduleOffDetails(off.kind, finding) },
  }
}

/**
 * The run of a check that grades data one refresh job keeps current. What it
 * finds stands aside while a person has the schedule that runs the job turned
 * off. `data` names the data in the reason.
 */
export function unlessRefreshOff(
  job: { kind: RefreshKind; data: string; code: string },
  grade: (ctx: DoctorContext) => CheckOutput,
): (ctx: DoctorContext) => CheckOutput {
  return (ctx) => {
    const output = grade(ctx)
    if (!ctx.project || !standsAside(output.status, hasOwnCause(output.code))) return output
    const on = storedSchedules(ctx, ctx.project.id)
    const combined = SchedulableRunKinds['data-refresh']
    const kind = feedingSchedule(on.has(job.kind), on.get(job.kind) === true, on.has(combined)) === 'own' ? job.kind : combined
    const schedule = on.get(kind) === false ? readableSchedule(ctx, ctx.project.id, kind) : undefined
    if (!schedule) return output
    return setAside(job.code, output, {
      kind,
      reason: `The ${kind} schedule is turned off, so ${job.data} data does not refresh on its own.`,
      turnOn: turnRefreshOn(ctx.project, schedule),
    })
  }
}

/**
 * A traffic check's result, with what it finds about one source set aside
 * while a person has that source's traffic-sync schedule turned off. The
 * schedule syncs one source, so whatever the check still finds in `others`
 * without it stands.
 */
export function unlessTrafficSyncOff<T extends TrafficSourceFacts>(
  ctx: DoctorContext,
  sources: T[],
  check: { code: string; grade: (sources: T[]) => CheckOutput; others: (sources: T[]) => T[] },
): CheckOutput {
  const output = check.grade(sources)
  if (!ctx.project || !standsAside(output.status, hasOwnCause(output.code))) return output
  const schedule = readableSchedule(ctx, ctx.project.id, SchedulableRunKinds['traffic-sync'])
  const source = sources.find(candidate => candidate.id === schedule?.sourceId)
  if (!schedule || !source || !pullsOnSchedule(source)) return output
  // Finding the last save scans the project's audit entries, so only while the schedule is off.
  const savedFor = schedule.enabled ? null : savedTrafficSource(ctx, ctx.project.id)
  if (!pausedFor(schedule.enabled, savedFor, source.id)) return output
  const rest = check.grade(check.others(sources).filter(candidate => candidate.id !== source.id))
  if (rest.status === CheckStatuses.warn || rest.status === CheckStatuses.fail) return rest
  return setAside(check.code, output, {
    kind: SchedulableRunKinds['traffic-sync'],
    reason: `The traffic-sync schedule for "${source.displayName}" is turned off, so ${stops(source)}.`,
    turnOn: turnTrafficSyncOn(ctx.project, source, schedule),
  })
}
