import { and, asc, eq } from 'drizzle-orm'
import { CheckCategories, CheckScopes, CheckStatuses, SchedulableRunKinds, shellQuote } from '@canonry/canonry-contracts'
import { schedules } from '@canonry/canonry-db'
import { schedulerCronRefusal } from '../../schedule-utils.js'
import type { CheckDefinition } from '../types.js'

/**
 * Every enabled cron schedule of the project is one the scheduler runs. The
 * writers refuse any other cron, but rows older versions saved stay stored:
 * the scheduler logs each as `cron.invalid` at every start and never runs it,
 * so without this check such a schedule stops without a word. A `seo-sync`
 * row is graded by `seo.data.recent-refresh` (`seo.data.schedule-invalid`), so
 * it is left out rather than reported twice; calendar rows are not crons.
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
    const crons = ctx.db
      .select({ kind: schedules.kind, cronExpr: schedules.cronExpr, timezone: schedules.timezone, recurrence: schedules.recurrence, updatedAt: schedules.updatedAt })
      .from(schedules)
      .where(and(eq(schedules.projectId, project.id), eq(schedules.enabled, true)))
      .orderBy(asc(schedules.kind))
      .all()
      .filter(row => !row.recurrence && row.kind !== SchedulableRunKinds['seo-sync'])
    if (crons.length === 0) {
      return { status: CheckStatuses.skipped, code: 'schedules.cron.none', summary: 'No enabled cron schedule to check.' }
    }
    const refused = crons.flatMap((row) => {
      const refusal = schedulerCronRefusal(row.cronExpr, row.timezone)
      return refusal
        ? [{ kind: row.kind, cron: row.cronExpr, timezone: row.timezone, updatedAt: row.updatedAt, reason: refusal.details.reason, message: refusal.message }]
        : []
    })
    if (refused.length === 0) {
      return {
        status: CheckStatuses.ok,
        code: 'schedules.cron.ok',
        summary: crons.length === 1 ? 'The enabled cron schedule can run.' : `All ${crons.length} enabled cron schedules can run.`,
        details: { checked: crons.length },
      }
    }
    const name = shellQuote(project.name)
    const only = refused.length === 1 ? refused[0]! : null
    const kind = only ? only.kind : '<kind>'
    // `schedule set` resends the stored timezone unless given one, `disable`
    // always does, and the route refuses a timezone the scheduler does not
    // know. So the fix names a zone, and a schedule stored in an unknown one
    // is removed, since it cannot be paused until it is set again with a zone.
    const unknownZone = refused.some(row => row.reason === 'timezone-unknown')
    const allUnknownZone = refused.every(row => row.reason === 'timezone-unknown')
    const fix = unknownZone
      ? `\`canonry schedule set ${name} --kind ${kind} --cron <expr> --timezone <tz>\``
      : `\`canonry schedule set ${name} --kind ${kind} --cron <expr>\``
    const pause = `\`canonry schedule disable ${name} --kind ${kind}\``
    // A remove cannot be undone and may run long after this was printed, from
    // an alert or a log, so it names the row's version: the route refuses it
    // once the row has been set again.
    const remove = `\`canonry schedule remove ${name} --kind ${kind} --expected-updated-at ${only ? shellQuote(only.updatedAt) : '<updatedAt>'}\``
    const stop = only
      ? (only.reason === 'timezone-unknown' ? `remove it with ${remove}` : `pause it with ${pause}`)
      : allUnknownZone
        ? `remove each with ${remove}`
        : unknownZone
          ? `pause each with ${pause}; one in an unknown timezone can be paused only once it is set again with a zone, or removed with ${remove}`
          : `pause each with ${pause}`
    return {
      status: CheckStatuses.warn,
      code: 'schedules.cron.unrunnable',
      summary: only
        ? `The scheduler cannot run the ${only.kind} schedule (cron \`${only.cron}\` in ${only.timezone}), so it never starts.`
        : `The scheduler cannot run ${refused.length} enabled schedules, so they never start: ${refused.map(row => row.kind).join(', ')}.`,
      remediation: only
        ? `${only.message} Then set it again with ${fix}, or ${stop}.`
        : `Each schedule's reason${unknownZone ? ' and updatedAt are' : ' is'} in details, which the doctor prints with \`--format json\`. Set each again with ${fix}, or ${stop}.`,
      details: { checked: crons.length, schedules: refused },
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
