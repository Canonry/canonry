import { asc, eq } from 'drizzle-orm'
import { CheckCategories, CheckScopes, CheckStatuses, isScheduleEnabled, SchedulableRunKinds, shellQuote } from '@canonry/canonry-contracts'
import { allSchedules as schedules } from '@canonry/canonry-db'
import { schedulerCronRefusal } from '../../schedule-utils.js'
import type { CheckDefinition } from '../types.js'

/**
 * How to stop schedules the scheduler cannot run. `schedule disable` resends
 * the stored timezone, which the route refuses when the scheduler does not
 * know it, so a row in an unknown one is removed instead.
 */
function stopOffer(rows: number, unknownZones: number): 'pause' | 'remove' | 'either' {
  if (unknownZones === 0) return 'pause'
  return unknownZones === rows ? 'remove' : 'either'
}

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
      .select({ enabled: schedules.enabled, integrationEnabled: schedules.integrationEnabled, kind: schedules.kind, cronExpr: schedules.cronExpr, timezone: schedules.timezone, recurrence: schedules.recurrence, updatedAt: schedules.updatedAt })
      .from(schedules)
      .where(eq(schedules.projectId, project.id))
      .orderBy(asc(schedules.kind))
      .all()
      .filter(row => isScheduleEnabled(row) && !row.recurrence && row.kind !== SchedulableRunKinds['seo-sync'])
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
    const each = only ? 'it' : 'each'
    const unknownZones = refused.filter(row => row.reason === 'timezone-unknown').length
    // `schedule set` keeps every setting it is not given, so a stored timezone
    // the scheduler does not know has to be replaced by name.
    const fix = unknownZones > 0
      ? `\`canonry schedule set ${name} --kind ${kind} --cron <expr> --timezone <tz>\``
      : `\`canonry schedule set ${name} --kind ${kind} --cron <expr>\``
    const pause = `\`canonry schedule disable ${name} --kind ${kind}\``
    // A remove cannot be undone and may run long after this was printed, from
    // an alert or a log, so it names the row's version: the route refuses it
    // once the row has been set again.
    const remove = `\`canonry schedule remove ${name} --kind ${kind} --expected-updated-at ${only ? shellQuote(only.updatedAt) : '<updatedAt>'}\``
    const stop = {
      pause: `pause ${each} with ${pause}`,
      remove: `remove ${each} with ${remove}`,
      either: `pause each with ${pause}; one in an unknown timezone can be paused only once it is set again with a zone, or removed with ${remove}`,
    }[stopOffer(refused.length, unknownZones)]
    return {
      status: CheckStatuses.warn,
      code: 'schedules.cron.unrunnable',
      summary: only
        ? `The scheduler cannot run the ${only.kind} schedule (cron \`${only.cron}\` in ${only.timezone}), so it never starts.`
        : `The scheduler cannot run ${refused.length} enabled schedules, so they never start: ${refused.map(row => row.kind).join(', ')}.`,
      remediation: only
        ? `${only.message} Then set it again with ${fix}, or ${stop}.`
        : `Each schedule's reason${unknownZones > 0 ? ' and updatedAt are' : ' is'} in details, which the doctor prints with \`--format json\`. Set each again with ${fix}, or ${stop}.`,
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
