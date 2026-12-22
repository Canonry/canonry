import { asc, eq } from 'drizzle-orm'
import { CheckCategories, CheckScopes, CheckStatuses, isScheduleEnabled, SchedulableRunKinds } from '@canonry/canonry-contracts'
import { allSchedules as schedules } from '@canonry/canonry-db'
import { schedulerCronRefusal } from '../../schedule-utils.js'
import type { CheckDefinition, DoctorContext, ProjectInfo } from '../types.js'
import { gradesDataRefreshSchedule, gradesTrafficSyncSchedule } from './sync-schedules.js'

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

function listed(words: readonly string[]): string {
  return words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

/**
 * Every enabled cron schedule of the project is one the scheduler runs. The
 * writers refuse any other cron, but rows older versions saved stay stored:
 * the scheduler logs each as `cron.invalid` at every start and never runs it,
 * so without this check such a schedule stops without a word. Rows another
 * check grades (`gradedElsewhere`) are named, not graded; calendar rows are
 * not crons.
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
      .select({ enabled: schedules.enabled, integrationEnabled: schedules.integrationEnabled, kind: schedules.kind, cronExpr: schedules.cronExpr, timezone: schedules.timezone, recurrence: schedules.recurrence })
      .from(schedules)
      .where(eq(schedules.projectId, project.id))
      .orderBy(asc(schedules.kind))
      .all()
      .filter(row => isScheduleEnabled(row) && !row.recurrence)
      .map(row => ({ ...row, gradedBy: gradedElsewhere(ctx, project, row.kind) }))
    const crons = rows.filter(row => !row.gradedBy)
    const elsewhere = rows.flatMap(row => (row.gradedBy ? [{ kind: row.kind, check: row.gradedBy }] : []))
    // Named so a pass here is never read as covering a schedule another check grades.
    const elsewhereNote = elsewhere.length === 0
      ? ''
      : elsewhere.length === 1
        ? ` The ${elsewhere[0]!.kind} schedule has its own check, ${elsewhere[0]!.check}.`
        : ` The ${listed(elsewhere.map(row => row.kind))} schedules have their own checks: ${listed(elsewhere.map(row => row.check))}.`
    const here = elsewhere.length > 0 ? ' checked here' : ''
    const elsewhereDetails = elsewhere.length > 0 ? { gradedElsewhere: elsewhere } : {}
    if (crons.length === 0) {
      return {
        status: CheckStatuses.skipped,
        code: 'schedules.cron.none',
        summary: elsewhere.length > 0 ? `No enabled cron schedule to check here.${elsewhereNote}` : 'No enabled cron schedule to check.',
        ...(elsewhere.length > 0 ? { details: elsewhereDetails } : {}),
      }
    }
    const refused = crons.flatMap((row) => {
      const refusal = schedulerCronRefusal(row.cronExpr, row.timezone)
      return refusal
        ? [{ kind: row.kind, cron: row.cronExpr, timezone: row.timezone, reason: refusal.details.reason, message: refusal.message }]
        : []
    })
    if (refused.length === 0) {
      return {
        status: CheckStatuses.ok,
        code: 'schedules.cron.ok',
        summary: `${crons.length === 1 ? `The enabled cron schedule${here} can run.` : `All ${crons.length} enabled cron schedules${here} can run.`}${elsewhereNote}`,
        details: { checked: crons.length, ...elsewhereDetails },
      }
    }
    const name = project.name
    const only = refused.length === 1 ? refused[0]! : null
    const kind = only ? only.kind : '<kind>'
    // `schedule set` keeps every setting it is not given, so a stored timezone
    // the scheduler does not know has to be replaced by name.
    const fix = refused.some(row => row.reason === 'timezone-unknown')
      ? `\`canonry schedule set ${name} --kind ${kind} --cron <expr> --timezone <tz>\``
      : `\`canonry schedule set ${name} --kind ${kind} --cron <expr>\``
    const pause = `\`canonry schedule disable ${name} --kind ${kind}\``
    return {
      status: CheckStatuses.warn,
      code: 'schedules.cron.unrunnable',
      summary: only
        ? `The scheduler cannot run the ${only.kind} schedule (cron \`${only.cron}\` in ${only.timezone}), so it never starts.`
        : `The scheduler cannot run ${refused.length} enabled schedules, so they never start: ${refused.map(row => row.kind).join(', ')}.`,
      remediation: only
        ? `${only.message} Then set it again with ${fix}, or pause it with ${pause}.`
        : `Each schedule's reason is in details. Set each again with ${fix}, or pause it with ${pause}.`,
      details: { checked: crons.length, schedules: refused, ...elsewhereDetails },
      alert: {
        label: 'Schedule never runs',
        line: only
          ? `The scheduler cannot run the ${only.kind} schedule, so it never starts.`
          : `The scheduler cannot run ${refused.length} schedules, so they never start.`,
        next: only ? `Set it again with ${fix}.` : `Set each again with ${fix}.`,
      },
    }
  },
}

export const SCHEDULE_CHECKS: readonly CheckDefinition[] = [scheduleCronCheck]
