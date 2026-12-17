import { and, desc, eq, ne } from 'drizzle-orm'
import {
  CheckCategories,
  CheckScopes,
  CheckStatuses,
  SchedulableRunKinds,
  TrafficSourceStatuses,
  TrafficSourceTypes,
  calendarRecurrenceSchema,
  shellQuote,
  type SchedulableRunKind,
} from '@canonry/canonry-contracts'
import { schedules, trafficSources } from '@canonry/canonry-db'
import { isValidTimezone, nextRunFromSchedule, schedulerRunsCron, validateCron } from '../../schedule-utils.js'
import { isCloudflareDirectPush } from '../../traffic-recording.js'
import { bingConnection, gaConnection, gscConnection } from './integration-sync.js'
import type { CheckDefinition, CheckOutput, DoctorContext, ProjectInfo } from '../types.js'

/**
 * IS ANYTHING GOING TO SYNC THIS AGAIN?
 *
 * Connecting a source syncs it once. Only a schedule syncs it after that, and
 * the Cloud Run and WordPress connects create none (Vercel and Cloudflare
 * Queue connects do). Search Console, GA4 and Bing connects create none
 * either. A project left with only its `doctor` schedule froze every source
 * after the first sync. The freshness checks spoke only once the data had aged
 * (traffic sync lag at 3 hours, GA4 and Search Console data at 3 and 5 days).
 * The GA4 and Search Console ones then suggest a data-refresh schedule beside
 * a manual sync, and the traffic checks mention the traffic-sync schedule only
 * to shorten one. These two checks read the schedule itself, so the gap shows
 * on the first doctor pass after connecting.
 *
 * Stored state only: no provider call, no scheduler call.
 */

/** The cadence `traffic.ts` gives the traffic-sync schedule a connect creates (`DEFAULT_TRAFFIC_SYNC_CRON`). */
export const TRAFFIC_SYNC_SCHEDULE_CRON = '*/30 * * * *'

type ScheduleRow = typeof schedules.$inferSelect
type SourceRow = typeof trafficSources.$inferSelect

function projectSchedule(ctx: DoctorContext, projectId: string, kind: SchedulableRunKind): ScheduleRow | undefined {
  // One schedule per (project, kind): `idx_schedules_project_kind`.
  return ctx.db.select().from(schedules)
    .where(and(eq(schedules.projectId, projectId), eq(schedules.kind, kind)))
    .get()
}

/**
 * Whether the scheduler ever fires this schedule (packages/canonry/src/scheduler.ts):
 * a calendar recurrence the strict schema parses, with a next date (it registers
 * a calendar with none, but never fires it), or a cron `schedulerRunsCron`
 * accepts, which node-cron reads and finds a next run for in the schedule's
 * zone. node-cron reads some crons no time matches (`0 0 1-7 * 1#5`), and older
 * versions of the route stored crons it cannot read (`5/15 * * * *`, February
 * 31). `sync-schedule-scheduler-parity.test.ts` holds the two reads together.
 */
function everRuns(schedule: ScheduleRow): boolean {
  if (schedule.recurrence) return calendarRecurrence(schedule) !== null && nextRunFromSchedule(schedule) !== null
  return schedulerRunsCron(schedule.cronExpr, schedule.timezone)
}

function scheduleDetails(schedule: ScheduleRow | undefined) {
  if (!schedule) return null
  return {
    id: schedule.id,
    enabled: schedule.enabled,
    cronExpr: schedule.cronExpr,
    preset: schedule.preset,
    timezone: schedule.timezone,
    sourceId: schedule.sourceId,
  }
}

function sourceDetails(source: SourceRow) {
  return {
    id: source.id,
    sourceType: source.sourceType,
    displayName: source.displayName,
    status: source.status,
    lastSyncedAt: source.lastSyncedAt,
  }
}

/** Pushed by a Cloudflare Worker, or imported from access logs: nothing for a schedule to pull. */
function pullsOnSchedule(source: SourceRow): boolean {
  return !isCloudflareDirectPush(source) && source.sourceType !== TrafficSourceTypes['generic-log']
}

/**
 * The sources that record the project's traffic: the connected one, or else
 * the ones whose last sync failed, which keep that role until another source
 * connects. This is the rule the sync route enforces ("Traffic source must be
 * active before it can sync"), so a failed source beside a connected one is
 * left out: it cannot sync, scheduled or not.
 */
function recordingSources(sources: readonly SourceRow[]): SourceRow[] {
  const connected = sources.filter(source => source.status === TrafficSourceStatuses.connected)
  if (connected.length > 0) return connected
  return sources.filter(source => source.status === TrafficSourceStatuses.error)
}

function stopsAt(source: SourceRow): string {
  return source.lastSyncedAt
    ? `its traffic stops at its last sync (${source.lastSyncedAt})`
    : 'it will not sync on its own (it has never synced)'
}

/**
 * A running cron schedule's cron, shell-quoted as one word, when the schedule
 * route would save it again. node-cron runs some crons `validateCron` refuses
 * (`0 0 * * MON`, `@daily`), which a row the route did not write can hold.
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

/** A calendar schedule's recurrence, or null for a cron schedule or a corrupt row. */
function calendarRecurrence(schedule: ScheduleRow) {
  return calendarRecurrenceSchema.safeParse(schedule.recurrence).data ?? null
}

/** How a schedule's timing reads in a summary: its cron or its calendar recurrence, then its time zone. */
function timingLabel(schedule: ScheduleRow): string {
  const recurrence = calendarRecurrence(schedule)
  const when = recurrence
    ? `every ${recurrence.everyDays === 1 ? 'day' : `${recurrence.everyDays} days`} at ${recurrence.time}`
    : schedule.cronExpr
  return `${when}, ${schedule.timezone}`
}

/**
 * The flag a printed `schedule set` needs for a row stored in a zone the
 * route refuses. The CLI resends the stored zone of any setting a command
 * leaves out, so without it the fix is refused as an invalid timezone.
 */
function unknownZoneFlag(schedule: ScheduleRow | undefined): string {
  return schedule && !isValidTimezone(schedule.timezone) ? ' --timezone=UTC' : ''
}

/**
 * The command that binds the traffic-sync schedule to `source`, keeping the
 * timing of a schedule that runs but points elsewhere. Every flag is written
 * out in full so the remediation guard checks it. The zone goes after `=`:
 * the CLI reads `--timezone -03:00` as a flag with no value.
 */
function trafficSyncCommand(projectName: string, source: SourceRow, schedule?: ScheduleRow): string {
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
  return `canonry schedule set ${project} --kind traffic-sync --source ${id} --cron "${TRAFFIC_SYNC_SCHEDULE_CRON}"${unknownZoneFlag(schedule)}`
}

/**
 * The project's traffic sources, newest first, with the ones that record its
 * traffic and, of those, the ones a schedule pulls. The traffic-sync check
 * grades the schedule only when some source is pulled.
 */
function trafficSyncSources(ctx: DoctorContext, project: ProjectInfo) {
  const sources = ctx.db.select().from(trafficSources)
    .where(and(eq(trafficSources.projectId, project.id), ne(trafficSources.status, TrafficSourceStatuses.archived)))
    // Newest first: when several sources could need the schedule, the fix names the one connected last,
    // which is the replacement when an older source failed.
    .orderBy(desc(trafficSources.createdAt), desc(trafficSources.id))
    .all()
  const recording = recordingSources(sources)
  return { sources, recording, pulled: recording.filter(pullsOnSchedule) }
}

/** Whether `traffic.source.sync-schedule` grades the project's traffic-sync schedule rather than skipping. */
export function gradesTrafficSyncSchedule(ctx: DoctorContext, project: ProjectInfo): boolean {
  return trafficSyncSources(ctx, project).pulled.length > 0
}

const trafficSyncScheduleCheck: CheckDefinition = {
  id: 'traffic.source.sync-schedule',
  category: CheckCategories.schedules,
  scope: CheckScopes.project,
  title: 'Traffic source sync schedule',
  run: (ctx): CheckOutput => {
    if (!ctx.project) {
      return {
        status: CheckStatuses.skipped,
        code: 'traffic.no-project',
        summary: 'Project context required for traffic source checks.',
        remediation: 'Run `canonry doctor --project <name>` to scope this check to a project.',
      }
    }
    const project = ctx.project
    const { sources, recording, pulled } = trafficSyncSources(ctx, project)
    if (sources.length === 0) {
      return { status: CheckStatuses.skipped, code: 'traffic.sync-schedule.no-source', summary: 'No traffic source is connected, so no sync schedule is needed.' }
    }
    if (recording.length === 0) {
      return { status: CheckStatuses.skipped, code: 'traffic.sync-schedule.no-active-source', summary: 'Only paused traffic sources exist, so no sync schedule is needed.' }
    }
    if (pulled.length === 0) {
      return {
        status: CheckStatuses.skipped,
        code: 'traffic.sync-schedule.push-only',
        summary: "The source that records this project's traffic is pushed to Canonry or imported from access logs, so it needs no sync schedule.",
      }
    }

    const schedule = projectSchedule(ctx, project.id, SchedulableRunKinds['traffic-sync'])
    const details = { sources: pulled.map(sourceDetails), schedule: scheduleDetails(schedule) }
    const name = shellQuote(project.name)
    const bound = schedule ? pulled.find(source => source.id === schedule.sourceId) : undefined

    if (schedule && bound) {
      if (schedule.enabled && everRuns(schedule)) {
        return {
          status: CheckStatuses.ok,
          code: 'traffic.sync-schedule.ok',
          summary: `The traffic-sync schedule syncs "${bound.displayName}" (${timingLabel(schedule)}).`,
          details,
        }
      }
      if (schedule.enabled) {
        const command = trafficSyncCommand(project.name, bound, schedule)
        return {
          status: CheckStatuses.fail,
          code: 'traffic.sync-schedule.invalid',
          summary: `The traffic-sync schedule for "${bound.displayName}" has a timing the scheduler cannot run, so ${stopsAt(bound)}.`,
          remediation: `Set a timing that runs: \`${command}\`.`,
          details,
          alert: {
            label: 'Traffic sync never runs',
            line: `The schedule that syncs "${bound.displayName}" has a timing the scheduler cannot run, so its traffic stops at its last sync.`,
            next: `Set a timing that runs with \`${command}\`.`,
          },
        }
      }
      // A `schedule set` the route accepts also turns the schedule back on.
      const resaves = enableResavesTiming(schedule)
      const command = resaves ? `canonry schedule enable ${name} --kind traffic-sync` : trafficSyncCommand(project.name, bound, schedule)
      return {
        status: CheckStatuses.fail,
        code: 'traffic.sync-schedule.disabled',
        summary: `The traffic-sync schedule for "${bound.displayName}" is turned off, so ${stopsAt(bound)}.`,
        remediation: resaves
          ? `Turn it back on: \`${command}\`.`
          : `Turn it back on with a new timing, because its stored one cannot be saved again: \`${command}\`.`,
        details,
        alert: {
          label: 'Traffic sync turned off',
          line: `The schedule that syncs "${bound.displayName}" is turned off, so its traffic stops at its last sync.`,
          next: `Turn it back on with \`${command}\`.`,
        },
      }
    }

    const source = pulled[0]!
    if (schedule) {
      const command = trafficSyncCommand(project.name, source, schedule)
      const target = schedule.sourceId ? `syncs source ${schedule.sourceId}, not "${source.displayName}"` : 'names no source'
      return {
        status: CheckStatuses.fail,
        code: 'traffic.sync-schedule.other-source',
        summary: `The traffic-sync schedule ${target}, so "${source.displayName}" stops at its last sync (${source.lastSyncedAt ?? 'never synced'}).`,
        remediation: `Point it at this source: \`${command}\`.`,
        details,
        alert: {
          label: 'Traffic sync points elsewhere',
          line: `The traffic-sync schedule does not sync "${source.displayName}", so its traffic stops at its last sync.`,
          next: `Point it here with \`${command}\`.`,
        },
      }
    }

    const command = trafficSyncCommand(project.name, source)
    return {
      status: CheckStatuses.fail,
      code: 'traffic.sync-schedule.missing',
      summary: `No schedule syncs the traffic source "${source.displayName}", so ${stopsAt(source)}.`,
      remediation: `Add one: \`${command}\`.`,
      details,
      alert: {
        label: 'Traffic sync not scheduled',
        line: `No schedule syncs "${source.displayName}", so its traffic stops at its last sync.`,
        next: `Add one with \`${command}\`.`,
      },
    }
  },
}

const REFRESHED_INTEGRATIONS = [
  { key: 'gsc', label: 'Search Console', connection: gscConnection },
  { key: 'ga4', label: 'GA4', connection: gaConnection },
  { key: 'bing', label: 'Bing', connection: bingConnection },
] as const

function listed(labels: readonly string[]): string {
  return labels.length <= 1 ? labels.join('') : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`
}

/** Each integration a data-refresh schedule refreshes, by the connection rules the sync failure checks use (`integration-sync.ts`). */
function refreshedIntegrationStates(ctx: DoctorContext, project: ProjectInfo) {
  return REFRESHED_INTEGRATIONS.map(integration => ({ ...integration, state: integration.connection(ctx, project).state }))
}

/** Whether `data-refresh.schedule` grades the project's data-refresh schedule rather than skipping. */
export function gradesDataRefreshSchedule(ctx: DoctorContext, project: ProjectInfo): boolean {
  return refreshedIntegrationStates(ctx, project).some(integration => integration.state === 'connected')
}

const dataRefreshScheduleCheck: CheckDefinition = {
  id: 'data-refresh.schedule',
  category: CheckCategories.schedules,
  scope: CheckScopes.project,
  title: 'Data refresh schedule',
  run: (ctx): CheckOutput => {
    if (!ctx.project) {
      return { status: CheckStatuses.skipped, code: 'data-refresh.schedule.no-project', summary: 'Project context required.' }
    }
    const project = ctx.project
    const states = refreshedIntegrationStates(ctx, project)
    const connected = states.filter(integration => integration.state === 'connected')
    if (connected.length === 0) {
      return states.every(integration => integration.state === 'store-unavailable')
        ? { status: CheckStatuses.skipped, code: 'data-refresh.schedule.store-unavailable', summary: 'No Search Console, GA4 or Bing connection store is configured for this deployment.' }
        : { status: CheckStatuses.skipped, code: 'data-refresh.schedule.not-connected', summary: 'Search Console, GA4 and Bing are not connected, so no data-refresh schedule is needed.' }
    }

    const schedule = projectSchedule(ctx, project.id, SchedulableRunKinds['data-refresh'])
    const names = listed(connected.map(integration => integration.label))
    const details = { connected: connected.map(integration => integration.key), schedule: scheduleDetails(schedule) }
    const name = shellQuote(project.name)

    if (schedule?.enabled && everRuns(schedule)) {
      return {
        status: CheckStatuses.ok,
        code: 'data-refresh.schedule.ok',
        summary: `The data-refresh schedule refreshes ${names} (${timingLabel(schedule)}).`,
        details,
      }
    }
    const their = connected.length === 1 ? 'its' : 'their'
    const setDaily = `canonry schedule set ${name} --kind data-refresh --preset daily${unknownZoneFlag(schedule)}`
    if (schedule?.enabled) {
      return {
        status: CheckStatuses.warn,
        code: 'data-refresh.schedule.invalid',
        summary: `The data-refresh schedule has a timing the scheduler cannot run, so ${names} data stops at its last sync.`,
        remediation: `Set a timing that runs: \`${setDaily}\`.`,
        details,
        alert: {
          label: 'Data refresh never runs',
          line: `The schedule that refreshes ${names} has a timing the scheduler cannot run, so ${their} data stops at the last sync.`,
          next: `Set a timing that runs with \`${setDaily}\`.`,
        },
      }
    }
    if (schedule) {
      // A `schedule set` the route accepts also turns the schedule back on.
      const resaves = enableResavesTiming(schedule)
      const command = resaves ? `canonry schedule enable ${name} --kind data-refresh` : setDaily
      return {
        status: CheckStatuses.warn,
        code: 'data-refresh.schedule.disabled',
        summary: `The data-refresh schedule is turned off, so ${names} data stops at its last sync.`,
        remediation: resaves
          ? `Turn it back on: \`${command}\`.`
          : `Turn it back on with a new timing, because its stored one cannot be saved again: \`${command}\`.`,
        details,
        alert: {
          label: 'Data refresh turned off',
          line: `The schedule that refreshes ${names} is turned off, so ${their} data stops at the last sync.`,
          next: `Turn it back on with \`${command}\`.`,
        },
      }
    }
    return {
      status: CheckStatuses.warn,
      code: 'data-refresh.schedule.missing',
      summary: `No data-refresh schedule exists, so ${names} data stops at its last sync.`,
      remediation: `Add one: \`${setDaily}\`.`,
      details,
      alert: {
        label: 'Data refresh not scheduled',
        line: `No schedule refreshes ${names}, so ${their} data stops at the last sync.`,
        next: `Add one with \`${setDaily}\`.`,
      },
    }
  },
}

export const SYNC_SCHEDULE_CHECKS: readonly CheckDefinition[] = [
  trafficSyncScheduleCheck,
  dataRefreshScheduleCheck,
]
