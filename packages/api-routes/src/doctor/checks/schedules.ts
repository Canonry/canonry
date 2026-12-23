import { asc, eq, sql } from 'drizzle-orm'
import { CheckCategories, CheckScopes, CheckStatuses, isScheduleEnabled, SchedulableRunKinds, shellQuote } from '@canonry/canonry-contracts'
import { allSchedules as schedules } from '@canonry/canonry-db'
import { calendarRecurrence, schedulerRefusal } from '../../schedule-utils.js'
import type { CheckDefinition, DoctorContext, ProjectInfo } from '../types.js'
import { canPause, keptCron, listed, turnRefreshOn, unknownZoneFlag, type StoredTiming } from './stored-schedules.js'
import { calendarLabel, gradesDataRefreshSchedule, gradesTrafficSyncSchedule, pausedRefreshJobs } from './sync-schedules.js'

/**
 * The check that grades the project's schedule of this kind instead, if one
 * does. Each prints a fix that fits its kind, so its rows are left out here
 * rather than reported twice. The SEO check grades every enabled `seo-sync`
 * row. The traffic-sync and data-refresh checks skip a project with nothing
 * for the schedule to sync, so this check still reports such a row.
 */
function gradedElsewhere(ctx: DoctorContext, project: ProjectInfo, kind: string): string | null {
  if (kind === SchedulableRunKinds['seo-sync']) return 'seo.data.recent-refresh'
  if (kind === SchedulableRunKinds['traffic-sync']) return gradesTrafficSyncSchedule(ctx, project) ? 'traffic.source.sync-schedule' : null
  if (kind === SchedulableRunKinds['data-refresh']) return gradesDataRefreshSchedule(ctx, project) ? 'data-refresh.schedule' : null
  return null
}

/**
 * Why nothing needs a row of these kinds that is graded here: `gradedElsewhere`
 * leaves it to its own check while something does.
 */
const UNNEEDED: Partial<Record<string, string>> = {
  [SchedulableRunKinds['traffic-sync']]: 'No traffic source needs it',
  [SchedulableRunKinds['data-refresh']]: 'No connected source needs it',
}

/**
 * What to offer for a schedule the scheduler cannot run. One the route would
 * not pause is removed instead. One nothing needs is only removed: the route
 * refuses to set a traffic-sync schedule whose source is gone, and a repaired
 * data-refresh would run each job that is turned off.
 */
function offeredFix(needed: boolean, pausable: boolean): 'set-or-pause' | 'set-or-remove' | 'remove' {
  if (!needed) return 'remove'
  return pausable ? 'set-or-pause' : 'set-or-remove'
}

/** The cadence to suggest when a stored timing cannot be kept: weekly for the runs that cost most, and daily for the rest. */
function suggestedPreset(kind: string): 'weekly' | 'daily' {
  const costly = kind === SchedulableRunKinds['answer-visibility'] || kind === SchedulableRunKinds['site-audit'] || kind === SchedulableRunKinds['backlinks-sync']
  return costly ? 'weekly' : 'daily'
}

/** A graded row with its version. Saves and runs move that, and a row the scheduler cannot run has no runs, so a printed command holds until somebody changes the row. */
type GradedRow = StoredTiming & { updatedAt: string }

/**
 * The step that sets a schedule again, with a command that runs as printed.
 * It keeps the stored timing when only the zone is at fault. Every flag is
 * written out in full so the remediation guard checks it.
 *
 * `schedule set` turns a paused schedule back on, and either fix may run long
 * after it was printed, from an alert or a log. So each names the row's
 * version, and the route refuses it once somebody has changed or removed the row.
 */
function setAgain(projectName: string, row: GradedRow): string {
  const project = shellQuote(projectName)
  const version = shellQuote(row.updatedAt)
  const zone = unknownZoneFlag(row)
  if (zone && schedulerRefusal({ ...row, timezone: 'UTC' }) === null) {
    // The recurrence schema admits only digits, dashes and a colon in these values.
    const calendar = calendarRecurrence(row.recurrence)
    if (calendar) return `Set it again with \`canonry schedule set ${project} --kind ${row.kind} --every-days ${calendar.everyDays} --start-date ${calendar.startDate} --at ${calendar.time}${zone} --expected-updated-at ${version}\``
    const cron = keptCron(row)
    if (cron) return `Set it again with \`canonry schedule set ${project} --kind ${row.kind} --cron ${cron}${zone} --expected-updated-at ${version}\``
  }
  return `Set it again, for example with \`canonry schedule set ${project} --kind ${row.kind} --preset ${suggestedPreset(row.kind)}${zone} --expected-updated-at ${version}\``
}

/** One refused schedule's next step for an alert, null when that has too many commands for one, and every way to clear it for the doctor. */
function fixes(ctx: DoctorContext, project: ProjectInfo, row: GradedRow): { needed: boolean; next: string | null; all: string } {
  const name = shellQuote(project.name)
  const needed = UNNEEDED[row.kind] === undefined
  const pause = `\`canonry schedule disable ${name} --kind ${row.kind}\``
  const remove = `\`canonry schedule remove ${name} --kind ${row.kind} --expected-updated-at ${shellQuote(row.updatedAt)}\``
  const offer = offeredFix(needed, canPause(row))
  if (offer === 'remove') {
    // Pausing a job hands it back to a combined refresh that is on (`refreshSchedules`). Once this one is gone, only the job's own schedule runs it again.
    const paused = row.kind === SchedulableRunKinds['data-refresh'] ? pausedRefreshJobs(ctx, project) : []
    if (paused.length === 0) {
      const next = `${UNNEEDED[row.kind]}, so remove it with ${remove}.`
      return { needed, next, all: next }
    }
    const all = `The ${listed(paused.map(job => job.kind))} ${paused.length === 1 ? 'schedule is' : 'schedules are'} turned off, so ${listed(paused.map(job => job.data))} data does not refresh on its own. `
      + `${turnRefreshOn(project, paused)} Either way, remove the data-refresh schedule, which no other source needs, with ${remove}.`
    return { needed, next: paused.length === 1 ? all : null, all }
  }
  const set = setAgain(project.name, row)
  return { needed, next: `${set}.`, all: `${set}, or ${offer === 'set-or-pause' ? `pause it with ${pause}` : `remove it with ${remove}`}.` }
}

/** How a refused schedule's timing reads in the summary. */
function refusedTiming(row: StoredTiming): string {
  if (!row.recurrence) return `cron \`${row.cronExpr}\` in ${row.timezone}`
  const calendar = calendarRecurrence(row.recurrence)
  return calendar ? `${calendarLabel(calendar)} in ${row.timezone}` : 'a calendar it cannot read'
}

/**
 * Every enabled schedule of the project is one the scheduler runs. The
 * writers refuse any other timing, but rows older versions saved stay stored:
 * the scheduler skips a cron or calendar it cannot read at every start, and
 * never fires a calendar in a timezone it does not know, so without this check
 * such a schedule stops without a word. Rows another check grades
 * (`gradedElsewhere`) are named, not graded.
 */
const scheduleCronCheck: CheckDefinition = {
  id: 'schedules.cron.runnable',
  category: CheckCategories.schedules,
  scope: CheckScopes.project,
  title: 'Schedules the scheduler can run',
  run: (ctx) => {
    const project = ctx.project
    if (!project) {
      return { status: CheckStatuses.skipped, code: 'schedules.cron.no-project', summary: 'Project context required.' }
    }
    const rows = ctx.db
      .select({ enabled: schedules.enabled, integrationEnabled: schedules.integrationEnabled, kind: schedules.kind, cronExpr: schedules.cronExpr, preset: schedules.preset, timezone: schedules.timezone, recurrence: sql<string | null>`${schedules.recurrence}`, updatedAt: schedules.updatedAt })
      .from(schedules)
      .where(eq(schedules.projectId, project.id))
      .orderBy(asc(schedules.kind))
      .all()
      .filter(isScheduleEnabled)
      // Read as text and parsed here, so a switched-off calendar that no longer parses cannot fail this check.
      .map(row => ({ ...row, recurrence: row.recurrence === null ? null : JSON.parse(row.recurrence) as unknown, gradedBy: gradedElsewhere(ctx, project, row.kind) }))
    const graded = rows.filter(row => !row.gradedBy)
    const elsewhere = rows.flatMap(row => (row.gradedBy ? [{ kind: row.kind, check: row.gradedBy }] : []))
    // Named so a pass here is never read as covering a schedule another check grades.
    const elsewhereNote = elsewhere.length === 0
      ? ''
      : elsewhere.length === 1
        ? ` The ${elsewhere[0]!.kind} schedule has its own check, ${elsewhere[0]!.check}.`
        : ` The ${listed(elsewhere.map(row => row.kind))} schedules have their own checks: ${listed(elsewhere.map(row => row.check))}.`
    const here = elsewhere.length > 0 ? ' checked here' : ''
    const elsewhereDetails = elsewhere.length > 0 ? { gradedElsewhere: elsewhere } : {}
    if (graded.length === 0) {
      return {
        status: CheckStatuses.skipped,
        code: 'schedules.cron.none',
        summary: elsewhere.length > 0 ? `No enabled schedule to check here.${elsewhereNote}` : 'No enabled schedule to check.',
        ...(elsewhere.length > 0 ? { details: elsewhereDetails } : {}),
      }
    }
    const refused = graded.flatMap((row) => {
      const refusal = schedulerRefusal(row)
      return refusal ? [{ ...refusal, row, fix: fixes(ctx, project, row) }] : []
    })
    if (refused.length === 0) {
      return {
        status: CheckStatuses.ok,
        code: 'schedules.cron.ok',
        summary: `${graded.length === 1 ? `The enabled schedule${here} can run.` : `All ${graded.length} enabled schedules${here} can run.`}${elsewhereNote}`,
        details: { checked: graded.length, ...elsewhereDetails },
      }
    }
    const only = refused.length === 1 ? refused[0]! : null
    return {
      status: CheckStatuses.warn,
      code: 'schedules.cron.unrunnable',
      summary: only
        ? `The scheduler cannot run the ${only.row.kind} schedule (${refusedTiming(only.row)}), so it never starts.`
        : `The scheduler cannot run ${refused.length} enabled schedules, so they never start: ${refused.map(({ row }) => row.kind).join(', ')}.`,
      remediation: only
        ? `${only.fix.needed ? `${only.message} ` : ''}${only.fix.all}`
        : `Each schedule's reason is in details, which the doctor prints with \`--format json\`. ${refused.map(({ row, fix }) => `${row.kind}: ${fix.all}`).join(' ')}`,
      details: {
        checked: graded.length,
        schedules: refused.map(({ row, reason, message }) => ({ kind: row.kind, cron: row.cronExpr, recurrence: row.recurrence, timezone: row.timezone, updatedAt: row.updatedAt, reason, message })),
        ...elsewhereDetails,
      },
      alert: {
        label: 'Schedule never runs',
        line: only
          ? `The scheduler cannot run the ${only.row.kind} schedule, so it never starts.`
          : `The scheduler cannot run ${refused.length} schedules, so they never start.`,
        // Chat receivers cut a long field, and half a command is worse than none.
        next: only?.fix.next ?? `Run \`canonry doctor --project ${shellQuote(project.name)} --check schedules.cron.runnable\` for ${only ? 'the commands that fix it' : "each one's fix"}.`,
      },
    }
  },
}

export const SCHEDULE_CHECKS: readonly CheckDefinition[] = [scheduleCronCheck]
