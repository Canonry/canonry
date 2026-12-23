import { and, desc, eq, sql } from 'drizzle-orm'
import {
  CheckStatuses,
  SchedulableRunKinds,
  TrafficSourceStatuses,
  TrafficSourceTypes,
  hasOwnCause,
  isScheduleEnabled,
  isValidTimezone,
  refreshKinds,
  shellQuote,
  type CheckScheduleOff,
  type CheckStatus,
  type RefreshKind,
  type SchedulableRunKind,
} from '@canonry/canonry-contracts'
import { allSchedules, auditLog, parseJsonColumn } from '@canonry/canonry-db'
import { TRAFFIC_SYNC_CRON, calendarRecurrence, schedulerRefusal, validateCron } from '../../schedule-utils.js'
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
/** A stored schedule's timing. Its calendar is untyped, because a row can hold one this version cannot read. */
export type StoredTiming = Pick<ScheduleRow, 'kind' | 'cronExpr' | 'preset' | 'timezone'> & { recurrence: unknown }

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

/** The project's stored schedules by kind, with what the refresh rules below ask of them. */
export function refreshSchedules(ctx: DoctorContext, projectId: string) {
  const stored: ReadonlyMap<string, StoredTiming & { on: boolean }> = new Map(ctx.db
    .select({
      kind: allSchedules.kind, enabled: allSchedules.enabled, integrationEnabled: allSchedules.integrationEnabled,
      cronExpr: allSchedules.cronExpr, preset: allSchedules.preset, timezone: allSchedules.timezone,
      // As text, because the column's JSON mode throws on one that does not parse, and this reads every schedule of the project.
      recurrence: sql<string | null>`${allSchedules.recurrence}`,
    })
    .from(allSchedules).where(eq(allSchedules.projectId, projectId)).all()
    .map(row => [row.kind, { ...row, recurrence: parseJsonColumn<unknown>(row.recurrence, row.recurrence), on: isScheduleEnabled(row) }]))
  const combined = stored.get(SchedulableRunKinds['data-refresh'])
  const combinedOn = combined !== undefined && combined.on
  const combinedRuns = combinedOn && everRuns(combined)
  const relies = (takesBack: boolean, kind: RefreshKind) => reliesOnCombinedRefresh(takesBack, stored.has(kind), stored.get(kind)?.on === true)
  return {
    stored,
    /** Whether the job needs a combined refresh that runs. A paused job does not need a broken one, because repairing that would restart the job. */
    relies: (kind: RefreshKind) => relies(combinedRuns, kind),
    /**
     * The schedule somebody turned off if the job's data stopped on purpose.
     * Pausing a job's own schedule hands the job back to a combined refresh
     * that is on. If that one cannot run, the data stopped by a fault.
     */
    feeding: (kind: RefreshKind): SchedulableRunKind => (relies(combinedOn, kind) ? SchedulableRunKinds['data-refresh'] : kind),
    /** Whether any refresh job is turned off, connected or not. A combined refresh would run it again. */
    anyOff: refreshKinds.some(kind => stored.get(kind)?.on === false),
  }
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

/** Whether the scheduler ever fires this schedule. */
export function everRuns(schedule: StoredTiming): boolean {
  return schedulerRefusal(schedule) === null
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
export function keptCron(schedule: StoredTiming): string | null {
  const cron = schedule.cronExpr.trim().split(/\s+/).join(' ')
  return validateCron(cron) ? shellQuote(cron) : null
}

/**
 * Whether `schedule enable` turns this schedule back on. It resends the stored
 * timing and zone, and the route saves them only when the scheduler runs them
 * and, for a cron, `validateCron` reads it. A row an older version saved can
 * fail either: `5/15 * * * *` or `0 0 * * MON`.
 */
function enableResavesTiming(schedule: StoredTiming): boolean {
  if (!everRuns(schedule)) return false
  return Boolean(schedule.recurrence) || schedule.preset !== null || keptCron(schedule) !== null
}

/**
 * Whether `schedule disable` saves this schedule: to pause one the scheduler
 * cannot run, or to confirm a pause a connect moved. It resends the stored
 * timing, and the route takes a cron it cannot read but no empty one, no
 * unknown zone and no calendar it cannot read.
 */
export function canPause(schedule: StoredTiming): boolean {
  if (!isValidTimezone(schedule.timezone)) return false
  return schedule.recurrence ? calendarRecurrence(schedule.recurrence) !== null : schedule.cronExpr !== ''
}

/**
 * The flag a printed `schedule set` needs for a row stored in a zone the
 * route refuses. The CLI resends the stored zone of any setting a command
 * leaves out, so without it the fix is refused as an invalid timezone.
 */
export function unknownZoneFlag(schedule: StoredTiming | undefined): string {
  return schedule && !isValidTimezone(schedule.timezone) ? ' --timezone=UTC' : ''
}

/**
 * The command that binds the traffic-sync schedule to `source`, keeping the
 * timing of a schedule that runs but points elsewhere. Every flag is written
 * out in full so the remediation guard checks it. The zone goes after `=`:
 * the CLI reads `--timezone -03:00` as a flag with no value.
 */
export function trafficSyncCommand(projectName: string, source: Pick<TrafficSourceFacts, 'id'>, schedule?: StoredTiming): string {
  const project = shellQuote(projectName)
  const id = shellQuote(source.id)
  if (schedule && everRuns(schedule)) {
    const zone = schedule.timezone === 'UTC' ? null : shellQuote(schedule.timezone)
    // The recurrence schema admits only digits, dashes and a colon in these values.
    const recurrence = calendarRecurrence(schedule.recurrence)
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

export function listed(words: readonly string[]): string {
  return words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

/** Commands to run, each in backticks. */
export function quoted(commands: readonly string[]): string {
  return listed(commands.map(command => `\`${command}\``))
}

const NOT_RESAVED = 'because its stored one cannot be saved again'

/** How to turn a stored traffic-sync schedule back on. */
export function turnTrafficSyncOn(project: ProjectInfo, source: Pick<TrafficSourceFacts, 'id'>, schedule: StoredTiming): string {
  return enableResavesTiming(schedule)
    ? `To turn it back on: \`canonry schedule enable ${shellQuote(project.name)} --kind traffic-sync\`.`
    // `schedule set` turns a traffic-sync schedule back on.
    : `To turn it back on, give it a new timing, ${NOT_RESAVED}: \`${trafficSyncCommand(project.name, source, schedule)}\`.`
}

/**
 * How to turn refresh schedules back on. `schedule enable` resends the stored
 * timing, so a row whose timing the route refuses is set first, and
 * `schedule set` keeps a paused refresh schedule paused.
 */
export function turnRefreshOn(project: ProjectInfo, rows: readonly StoredTiming[]): string {
  const name = shellQuote(project.name)
  const them = rows.length === 1 ? 'it' : 'them'
  const enable = quoted(rows.map(row => `canonry schedule enable ${name} --kind ${row.kind}`))
  const retimed = rows.filter(row => !enableResavesTiming(row))
  if (retimed.length === 0) return `To turn ${them} back on: ${enable}.`
  const set = quoted(retimed.map(row => `canonry schedule set ${name} --kind ${row.kind} --preset daily${unknownZoneFlag(row)}`))
  const which = rows.length === 1 ? 'it' : listed(retimed.map(row => row.kind))
  const timing = retimed.length === 1 ? `a new timing, ${NOT_RESAVED}` : 'new timings, because their stored ones cannot be saved again'
  return `To turn ${them} back on, first give ${which} ${timing}: ${set}. Then: ${enable}.`
}

/** The commands that give each of these refresh jobs a schedule of its own. */
export function scheduleEach(project: ProjectInfo, kinds: readonly RefreshKind[]): string[] {
  return kinds.map(kind => `canonry schedule set ${shellQuote(project.name)} --kind ${kind} --preset daily`)
}

/**
 * How to refresh the jobs that have no schedule. A combined refresh also runs
 * each job whose own schedule is off, so while any is, no fix sets one or turns
 * it on: each job gets a schedule of its own, and a combined one that is on but
 * cannot run is removed, so that nobody repairs it later.
 */
export function refreshFix(anyOff: boolean, combinedOn: boolean): 'combined' | 'own' | 'own-and-remove' {
  if (!anyOff) return 'combined'
  return combinedOn ? 'own-and-remove' : 'own'
}

/**
 * The schedule to suggest for a job that has none, by `refreshFix`. Null while
 * one is stored: setting it again would replace its timing or leave it paused,
 * and the schedule checks say what is wrong with it.
 */
export function missingSchedule(ctx: DoctorContext, project: ProjectInfo, kind: RefreshKind): SchedulableRunKind | null {
  const { stored, anyOff } = refreshSchedules(ctx, project.id)
  if (stored.has(kind) || stored.has(SchedulableRunKinds['data-refresh'])) return null
  return refreshFix(anyOff, false) === 'combined' ? SchedulableRunKinds['data-refresh'] : kind
}

/** How to refresh these jobs again while the combined refresh they rely on is turned off. `data` names what they keep current. */
export function refreshAgain(project: ProjectInfo, combined: StoredTiming, anyOff: boolean, jobs: { data: string; kinds: readonly RefreshKind[] }): string {
  return refreshFix(anyOff, false) === 'combined'
    ? turnRefreshOn(project, [combined])
    : `To refresh ${jobs.data} without the jobs that are turned off: ${quoted(scheduleEach(project, jobs.kinds))}.`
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
 * Whether only the combined refresh keeps a job's data current. A job whose
 * own schedule is on leaves it, whether or not the scheduler can run that
 * schedule (`refresh-queue.ts`), and `schedules.cron.runnable` reports one it
 * cannot. One whose own schedule is off is back in a combined refresh that
 * `takesBack` such jobs. While none does, somebody turned that job off.
 */
function reliesOnCombinedRefresh(takesBack: boolean, ownStored: boolean, ownOn: boolean): boolean {
  if (!ownStored) return true
  return takesBack && !ownOn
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
    const { stored, feeding, anyOff } = refreshSchedules(ctx, ctx.project.id)
    const kind = feeding(job.kind)
    const schedule = stored.get(kind)?.on === false ? readableSchedule(ctx, ctx.project.id, kind) : undefined
    if (!schedule) return output
    return setAside(job.code, output, {
      kind,
      reason: `The ${kind} schedule is turned off, so ${job.data} data does not refresh on its own.`,
      turnOn: kind === job.kind ? turnRefreshOn(ctx.project, [schedule]) : refreshAgain(ctx.project, schedule, anyOff, { data: job.data, kinds: [job.kind] }),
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
