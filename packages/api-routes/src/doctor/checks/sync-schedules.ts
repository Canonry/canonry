import { and, desc, eq, ne } from 'drizzle-orm'
import {
  CheckCategories,
  CheckScopes,
  CheckStatuses,
  SchedulableRunKinds,
  TrafficSourceStatuses,
  shellQuote,
  type SchedulableRunKind,
} from '@canonry/canonry-contracts'
import { trafficSources } from '@canonry/canonry-db'
import { bingConnection, gaConnection, gscConnection } from './integration-sync.js'
import {
  calendarRecurrence,
  disableResaves,
  everRuns,
  feedingSchedule,
  pausedFor,
  projectSchedule,
  pullsOnSchedule,
  recordingSources,
  savedTrafficSource,
  scheduleOffDetails,
  stops,
  storedSchedules,
  trafficSyncCommand,
  turnRefreshOn,
  turnTrafficSyncOn,
  unknownZoneFlag,
  type ScheduleRow,
} from './stored-schedules.js'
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

type SourceRow = typeof trafficSources.$inferSelect

/** What a project's one schedule of a kind does for the data it should keep current. */
function scheduleState(stored: boolean, syncsThis: boolean, enabled: boolean, runs: boolean): 'missing' | 'other-source' | 'disabled' | 'invalid' | 'ok' {
  if (!stored) return 'missing'
  if (!syncsThis) return 'other-source'
  if (!enabled) return 'disabled'
  return runs ? 'ok' : 'invalid'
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

/** `stops`, with the time of the source's last sync. */
function stopsAt(source: SourceRow): string {
  return `${stops(source)} (${source.lastSyncedAt ?? 'it has never synced'})`
}

/** How a schedule's timing reads in a summary: its cron or its calendar recurrence, then its time zone. */
function timingLabel(schedule: ScheduleRow): string {
  const recurrence = calendarRecurrence(schedule)
  const when = recurrence
    ? `every ${recurrence.everyDays === 1 ? 'day' : `${recurrence.everyDays} days`} at ${recurrence.time}`
    : schedule.cronExpr
  return `${when}, ${schedule.timezone}`
}

/** One finding: the same commands, once in the fix and once in the alert. */
function finding(
  status: CheckOutput['status'],
  code: string,
  text: { summary: string; label: string; line: string; fix: string; commands: readonly string[] },
  details: Record<string, unknown>,
): CheckOutput {
  const { summary, label, line, fix } = text
  const commands = quoted(text.commands)
  return {
    status,
    code,
    summary,
    remediation: `${fix}: ${commands}.`,
    details,
    alert: { label, line, next: `${fix} with ${commands}.` },
  }
}

export function listed(words: readonly string[]): string {
  return words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

/** Commands to run, each in backticks. */
function quoted(commands: readonly string[]): string {
  return listed(commands.map(command => `\`${command}\``))
}

/**
 * A schedule that is turned off. Only a person turns one off, so this is their
 * choice, not a fault: it says how to turn it back on, and skipped never
 * alerts. An alert this check had opened closes without being called fixed.
 */
function turnedOff(code: string, kind: SchedulableRunKind, summary: string, remediation: string, details: Record<string, unknown>): CheckOutput {
  return { status: CheckStatuses.skipped, code, summary, remediation, details: { ...details, ...scheduleOffDetails(kind) } }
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
    const bound = pulled.find(source => source.id === schedule?.sourceId)
    const source = bound ?? pulled[0]!
    const name = source.displayName
    const details = { sources: pulled.map(sourceDetails), schedule: scheduleDetails(schedule) }
    const command = trafficSyncCommand(project.name, source, schedule)
    switch (scheduleState(schedule !== undefined, bound !== undefined, schedule?.enabled === true, schedule !== undefined && everRuns(schedule))) {
      case 'missing':
        return finding(CheckStatuses.fail, 'traffic.sync-schedule.missing', {
          summary: `No schedule syncs the traffic source "${name}", so ${stopsAt(source)}.`,
          label: 'Traffic sync not scheduled',
          line: `No schedule syncs "${name}", so ${stops(source)}.`,
          fix: 'Add one',
          commands: [command],
        }, details)
      case 'other-source':
        return finding(CheckStatuses.fail, 'traffic.sync-schedule.other-source', {
          summary: `No schedule syncs the traffic source "${name}", so ${stopsAt(source)}. The traffic-sync schedule ${schedule!.sourceId ? `is set to source ${schedule!.sourceId} instead` : 'names no source'}.`,
          label: 'Traffic sync points elsewhere',
          line: `The traffic-sync schedule does not sync "${name}", so ${stops(source)}.`,
          fix: 'Point it at this source',
          commands: [command],
        }, details)
      case 'disabled': {
        const turnOn = turnTrafficSyncOn(project, source, schedule!)
        const savedFor = savedTrafficSource(ctx, project.id)
        if (pausedFor(schedule!.enabled, savedFor, source.id)) {
          return turnedOff('traffic.sync-schedule.disabled', SchedulableRunKinds['traffic-sync'], `The traffic-sync schedule for "${name}" is turned off, so ${stopsAt(source)}.`, turnOn, details)
        }
        // A connect moved the schedule here and left it off. Nobody chose that for this source, so its data checks still report.
        return turnedOff(
          'traffic.sync-schedule.disabled',
          SchedulableRunKinds['traffic-sync'],
          `The traffic-sync schedule was turned off before it moved to "${name}", so ${stopsAt(source)}.`,
          disableResaves(schedule!) ? `${turnOn} To keep it off for this source too, which also quiets its data checks: \`canonry schedule disable ${shellQuote(project.name)} --kind traffic-sync\`.` : turnOn,
          { ...details, turnedOffFor: savedFor },
        )
      }
      case 'invalid':
        return finding(CheckStatuses.fail, 'traffic.sync-schedule.invalid', {
          summary: `The traffic-sync schedule for "${name}" has a timing the scheduler cannot run, so ${stopsAt(source)}.`,
          label: 'Traffic sync never runs',
          line: `The schedule that syncs "${name}" has a timing the scheduler cannot run, so ${stops(source)}.`,
          fix: 'Set a timing that runs',
          commands: [command],
        }, details)
      case 'ok':
        return {
          status: CheckStatuses.ok,
          code: 'traffic.sync-schedule.ok',
          summary: `The traffic-sync schedule syncs "${name}" (${timingLabel(schedule!)}).`,
          details,
        }
    }
  },
}

/**
 * The connections this check covers, with the jobs the combined data refresh
 * runs for each and the data each job keeps current. It also refreshes
 * Business Profile, the ad accounts, Tag Manager and web analytics; nothing
 * here reports those without a schedule.
 */
const REFRESHED_INTEGRATIONS = [
  { key: 'gsc', label: 'Search Console', jobs: [{ kind: SchedulableRunKinds['gsc-sync'], data: 'Search Console' }], connection: gscConnection },
  { key: 'ga4', label: 'GA4', jobs: [{ kind: SchedulableRunKinds['ga-sync'], data: 'GA4' }], connection: gaConnection },
  {
    key: 'bing',
    label: 'Bing',
    jobs: [
      { kind: SchedulableRunKinds['bing-sync'], data: 'Bing search' },
      { kind: SchedulableRunKinds['bing-inspect-sitemap'], data: 'Bing index coverage' },
    ],
    connection: bingConnection,
  },
] as const

/**
 * Each integration by the connection rules the sync failure checks use
 * (`integration-sync.ts`), with the jobs only the data-refresh schedule runs
 * (`feedingSchedule`). A job whose own schedule is on leaves the combined
 * refresh whether or not the scheduler can run that schedule, and
 * `schedules.cron.runnable` reports a cron it cannot. One somebody turned off,
 * with no combined refresh to go back to, is not asked about.
 */
function refreshedIntegrations(ctx: DoctorContext, project: ProjectInfo) {
  const on = storedSchedules(ctx, project.id)
  const hasCombined = on.has(SchedulableRunKinds['data-refresh'])
  return REFRESHED_INTEGRATIONS.map(({ key, label, jobs, connection }) => ({
    key,
    label,
    state: connection(ctx, project).state,
    jobs,
    combined: jobs.filter(job => feedingSchedule(on.has(job.kind), on.get(job.kind) === true, hasCombined) !== 'own'),
    off: jobs.filter(job => on.get(job.kind) === false).map(job => job.kind),
  }))
}

const usesCombinedRefresh = (integration: ReturnType<typeof refreshedIntegrations>[number]) => integration.state === 'connected' && integration.combined.length > 0

/** Whether `data-refresh.schedule` grades the project's data-refresh schedule rather than skipping. */
export function gradesDataRefreshSchedule(ctx: DoctorContext, project: ProjectInfo): boolean {
  return refreshedIntegrations(ctx, project).some(usesCombinedRefresh)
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
    const integrations = refreshedIntegrations(ctx, project)
    const connected = integrations.filter(integration => integration.state === 'connected')
    if (connected.length === 0) {
      return integrations.every(integration => integration.state === 'store-unavailable')
        ? { status: CheckStatuses.skipped, code: 'data-refresh.schedule.store-unavailable', summary: 'No Search Console, GA4 or Bing connection store is configured for this deployment.' }
        : { status: CheckStatuses.skipped, code: 'data-refresh.schedule.not-connected', summary: 'Search Console, GA4 and Bing are not connected, so there is no refresh for this check to grade.' }
    }
    const refreshed = connected.filter(usesCombinedRefresh)
    const off = connected.flatMap(integration => integration.off)
    if (refreshed.length === 0) {
      const names = listed(connected.map(integration => integration.label))
      return {
        status: CheckStatuses.skipped,
        code: 'data-refresh.schedule.own-schedules',
        summary: `${names} ${connected.length === 1 ? 'has its own schedule, so it needs' : 'have their own schedules, so they need'} no data-refresh schedule.${off.length > 0 ? ` Turned off: ${listed(off)}.` : ''}`,
        remediation: off.length > 0
          ? `To turn ${off.length === 1 ? 'it' : 'them'} back on: ${quoted(off.map(kind => `canonry schedule enable ${shellQuote(project.name)} --kind ${kind}`))}.`
          : null,
      }
    }

    const schedule = projectSchedule(ctx, project.id, SchedulableRunKinds['data-refresh'])
    // Bing alone has two jobs. When only one of them relies on this schedule, name that one's data.
    const names = listed(refreshed.map(({ label, jobs, combined }) => (combined.length === jobs.length ? label : listed(combined.map(job => job.data)))))
    const their = refreshed.length === 1 ? 'its' : 'their'
    const relying = refreshed.flatMap(integration => integration.combined.map(job => job.kind))
    const details = {
      connected: connected.map(integration => integration.key),
      jobs: relying,
      schedule: scheduleDetails(schedule),
    }
    const setDaily = `canonry schedule set ${shellQuote(project.name)} --kind data-refresh --preset daily${unknownZoneFlag(schedule)}`
    switch (scheduleState(schedule !== undefined, true, schedule?.enabled === true, schedule !== undefined && everRuns(schedule))) {
      case 'missing':
        return finding(CheckStatuses.warn, 'data-refresh.schedule.missing', {
          summary: `No data-refresh schedule exists, so ${names} data stops at its last sync.`,
          label: 'Data refresh not scheduled',
          line: `No schedule refreshes ${names}, so ${their} data stops at the last sync.`,
          fix: off.length > 0 && relying.length > 1 ? 'Add one each' : 'Add one',
          // A combined refresh would also run a job somebody turned off, so beside one each unscheduled job gets its own.
          commands: off.length === 0 ? [setDaily] : relying.map(kind => `canonry schedule set ${shellQuote(project.name)} --kind ${kind} --preset daily`),
        }, details)
      case 'disabled':
        return turnedOff('data-refresh.schedule.disabled', SchedulableRunKinds['data-refresh'], `The data-refresh schedule is turned off, so ${names} data stops at its last sync.`, turnRefreshOn(project, schedule!), details)
      case 'invalid':
        return finding(CheckStatuses.warn, 'data-refresh.schedule.invalid', {
          summary: `The data-refresh schedule has a timing the scheduler cannot run, so ${names} data stops at its last sync.`,
          label: 'Data refresh never runs',
          line: `The schedule that refreshes ${names} has a timing the scheduler cannot run, so ${their} data stops at the last sync.`,
          fix: 'Set a timing that runs',
          commands: [setDaily],
        }, details)
      // A data-refresh schedule names no source, so it is never bound to another one.
      case 'other-source':
      case 'ok':
        return {
          status: CheckStatuses.ok,
          code: 'data-refresh.schedule.ok',
          summary: `The data-refresh schedule refreshes ${names} (${timingLabel(schedule!)}).`,
          details,
        }
    }
  },
}

export const SYNC_SCHEDULE_CHECKS: readonly CheckDefinition[] = [
  trafficSyncScheduleCheck,
  dataRefreshScheduleCheck,
]
