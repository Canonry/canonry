import { isRefreshKind, SchedulableRunKinds, schedulePreviewRequestSchema, scheduleUpsertRequestSchema, formatZonedTimestamp, shellQuote, type SchedulePreviewRequest } from '@canonry/canonry-contracts'
import type { ScheduleDto, SiteAuditScheduleChecks } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { positiveIntegerFlag } from '../cli-command-helpers.js'
import { CliError, isMachineFormat, parseCliInput, usageError } from '../cli-error.js'
import { emitJsonl, printJson } from '../cli-output.js'

export async function previewSchedule(project: string, timing: Partial<SchedulePreviewRequest>, format?: string): Promise<void> {
  const parsed = schedulePreviewRequestSchema.safeParse(timing)
  if (!parsed.success) throw usageError('Invalid schedule timing', { message: parsed.error.issues.map(issue => issue.message).join('; ') })
  const preview = await getClient().previewSchedule(project, parsed.data)
  if (format === 'jsonl') { emitJsonl([preview]); return }
  if (format === 'json') { printJson(preview); return }
  console.log(`Next run: ${preview.nextRunAt ? formatZonedTimestamp(preview.nextRunAt, preview.timezone) : 'No future occurrence'}`)
  console.log('Preview only. No schedule was saved or enabled.')
}

export async function listSchedules(project: string, format?: string): Promise<void> {
  const schedules = await getClient().listSchedules(project)
  if (format === 'jsonl') { emitJsonl(schedules); return }
  if (format === 'json') { printJson(schedules); return }
  if (!schedules.length) console.log(`No schedules configured for "${project}"`)
  for (const schedule of schedules) printSchedule(schedule)
}

function getClient() {
  return createApiClient()
}

export async function setSchedule(project: string, opts: {
  /** Refuse a project that already has this schedule instead of replacing it. */
  createOnly?: boolean
  kind?: string
  sourceId?: string
  /** Scan checks for a site-audit schedule; null resets them, undefined keeps them. */
  siteAudit?: Partial<SiteAuditScheduleChecks> | null
  preset?: string
  cron?: string
  everyDays?: string
  startDate?: string
  at?: string
  timezone?: string
  providers?: string[]
  /** Refuse the save unless the stored schedule is still this version. */
  expectedUpdatedAt?: string
  format?: string
}): Promise<void> {
  const recurrence = [opts.everyDays, opts.startDate, opts.at].some(value => value !== undefined)
    ? parseCliInput(scheduleUpsertRequestSchema, {
        recurrence: {
          everyDays: positiveIntegerFlag(opts.everyDays ?? '', 'Error: --every-days must be a positive integer'),
          startDate: opts.startDate,
          time: opts.at,
        },
      }, 'The schedule').recurrence
    : undefined
  const client = getClient()
  // PUT /schedule REPLACES the row: the request schema defaults `timezone` to
  // 'UTC' and `providers` to [] when they are absent. So a flag-only body
  // silently relocates the schedule and drops its pinned providers, which then
  // falls back to the project's provider list on the next run. Read the current
  // schedule and carry forward everything the caller did not explicitly set,
  // exactly as enableSchedule/disableSchedule already do.
  const refreshSchedule = opts.kind !== undefined && (opts.kind === SchedulableRunKinds['data-refresh'] || isRefreshKind(opts.kind))
  // A create carries nothing forward, and the server refuses it over any row.
  const current = opts.createOnly ? undefined : await client.getSchedule(project, opts.kind).catch((error: unknown) => {
    // Refresh schedules require a successful read or confirmed absence before writing.
    if (refreshSchedule && !(error instanceof CliError && error.code === 'NOT_FOUND')) throw error
    return undefined
  })
  const timingGiven = Boolean(recurrence || opts.preset || opts.cron)
  if (!current && !timingGiven) {
    // Check flags alone keep the current timing, so there has to be one.
    throw usageError(`Error: "${project}" has no ${opts.kind ?? 'answer-visibility'} schedule yet; add --preset, --cron, or --every-days with --start-date and --at`, {
      message: 'no schedule to keep the timing of; a timing is required to create one',
      details: { command: 'schedule.set', project, kind: opts.kind ?? 'answer-visibility' },
    })
  }
  const body: Record<string, unknown> = {}
  if (opts.kind) body.kind = opts.kind
  else if (current) body.kind = current.kind

  // Timing is exclusive: an explicitly supplied one replaces whatever is set.
  if (recurrence) body.recurrence = recurrence
  else if (opts.preset) body.preset = opts.preset
  else if (opts.cron) body.cron = opts.cron
  else if (current?.recurrence) body.recurrence = current.recurrence
  else if (current?.preset) body.preset = current.preset
  else if (current?.cronExpr) body.cron = current.cronExpr

  if (opts.timezone) body.timezone = opts.timezone
  else if (current) body.timezone = current.timezone

  if (opts.providers?.length) body.providers = opts.providers
  else if (current?.providers.length) body.providers = current.providers

  if (opts.sourceId) body.sourceId = opts.sourceId
  else if (current?.sourceId) body.sourceId = current.sourceId

  // Omitted, the server keeps the schedule's current checks.
  if (opts.siteAudit !== undefined) body.siteAudit = opts.siteAudit

  if (refreshSchedule) {
    body.enabled = current?.enabled ?? true
    body.expectedUpdatedAt = current?.updatedAt ?? null
  } else if (current) {
    body.expectedUpdatedAt = current.updatedAt
  } else if (opts.createOnly) {
    body.expectedUpdatedAt = null
  }
  // The caller's version wins over the one just read, or a command written for an older one would always match.
  if (opts.expectedUpdatedAt !== undefined) body.expectedUpdatedAt = opts.expectedUpdatedAt

  const result: ScheduleDto = await client.putSchedule(project, body).catch((error: unknown) => {
    if (!opts.createOnly || !(error instanceof CliError) || error.code !== 'SCHEDULE_VERSION_CONFLICT') throw error
    const kind = opts.kind ?? SchedulableRunKinds['answer-visibility']
    throw new CliError({
      code: error.code,
      message: `"${project}" already has a schedule of kind ${kind}, so nothing changed. Show it: cnry schedule show ${shellQuote(project)}${opts.kind ? ` --kind ${kind}` : ''}`,
      details: error.details,
      exitCode: error.exitCode,
    })
  })
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  console.log(`Schedule set for "${project}" (kind: ${result.kind}):`)
  printSchedule(result)
}

export async function showSchedule(project: string, format?: string, kind?: string): Promise<void> {
  const client = getClient()
  const result: ScheduleDto = await client.getSchedule(project, kind)

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  printSchedule(result)
}

export async function enableSchedule(project: string, format?: string, kind?: string): Promise<void> {
  const client = getClient()
  const current: ScheduleDto = await client.getSchedule(project, kind)
  const body: Record<string, unknown> = { kind: current.kind, timezone: current.timezone, enabled: true, expectedUpdatedAt: current.updatedAt }
  if (current.recurrence) body.recurrence = current.recurrence
  else if (current.preset) body.preset = current.preset
  else body.cron = current.cronExpr
  if (current.providers.length) body.providers = current.providers
  if (current.sourceId) body.sourceId = current.sourceId

  const result: ScheduleDto = await client.putSchedule(project, body)
  if (isMachineFormat(format)) {
    printJson(result)
    return
  }
  console.log(`Schedule enabled for "${project}" (kind: ${result.kind})`)
}

export async function disableSchedule(project: string, format?: string, kind?: string): Promise<void> {
  const client = getClient()
  const current: ScheduleDto = await client.getSchedule(project, kind)
  const body: Record<string, unknown> = { kind: current.kind, timezone: current.timezone, enabled: false, expectedUpdatedAt: current.updatedAt }
  if (current.recurrence) body.recurrence = current.recurrence
  else if (current.preset) body.preset = current.preset
  else body.cron = current.cronExpr
  if (current.providers.length) body.providers = current.providers
  if (current.sourceId) body.sourceId = current.sourceId

  const result: ScheduleDto = await client.putSchedule(project, body)
  if (isMachineFormat(format)) {
    printJson(result)
    return
  }
  console.log(`Schedule disabled for "${project}" (kind: ${result.kind})`)
}

export async function removeSchedule(project: string, format?: string, kind?: string, expectedUpdatedAt?: string): Promise<void> {
  const client = getClient()
  await client.deleteSchedule(project, kind, expectedUpdatedAt)
  const resolvedKind = kind ?? 'answer-visibility'
  if (isMachineFormat(format)) {
    printJson({ project, kind: resolvedKind, removed: true })
    return
  }
  console.log(`Schedule removed for "${project}" (kind: ${resolvedKind})`)
}

/**
 * `2026-09-23 11:00 (+02:00) / 09:00Z`. Local first, because that is what the
 * operator asked for; UTC second, because that is what the scheduler stores.
 * Falls back to the raw timestamp if the timezone is unknown to the runtime.
 */
export function formatNextRun(nextRunAt: string, timezone: string): string {
  const at = new Date(nextRunAt)
  if (Number.isNaN(at.getTime())) return nextRunAt
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'longOffset',
    }).formatToParts(at)
    const get = (type: string): string => parts.find(part => part.type === type)?.value ?? ''
    const offset = (get('timeZoneName').replace('GMT', '') || '+00:00')
    const local = `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
    const utc = `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}Z`
    return `${local} (${offset}) / ${utc}`
  } catch {
    return nextRunAt
  }
}

/** "full site, dead links, location, agent checks": what each scheduled scan covers. */
export function siteAuditChecksLine(checks: SiteAuditScheduleChecks): string {
  return ['full site', checks.checkDeadLinks && 'dead links', checks.includeGeo && 'location', checks.includeAgentSkills && 'agent checks']
    .filter(Boolean)
    .join(', ')
}

export function printSchedule(s: ScheduleDto): void {
  console.log(`  Kind:      ${s.kind}`)
  // Only show the friendly preset name when set — without this guard, schedules
  // configured via `--cron` print the cron expression twice (once on this line,
  // once on the next).
  if (s.preset) {
    console.log(`  Preset:    ${s.preset}`)
  }
  if (s.recurrence) {
    console.log(`  Every:     ${s.recurrence.everyDays} day(s)`)
    console.log(`  Start:     ${s.recurrence.startDate}`)
    console.log(`  At:        ${s.recurrence.time}`)
  } else {
    console.log(`  Cron:      ${s.cronExpr}`)
  }
  console.log(`  Timezone:  ${s.timezone}`)
  console.log(`  Enabled:   ${s.enabled ? 'yes' : 'no'}`)
  if (s.kind === 'traffic-sync' && s.sourceId) {
    console.log(`  Source:    ${s.sourceId}`)
  }
  if (s.kind === 'site-audit' && s.siteAudit) {
    console.log(`  Checks:    ${siteAuditChecksLine(s.siteAudit)}`)
  }
  if (s.providers.length) {
    console.log(`  Providers: ${s.providers.join(', ')}`)
  }
  if (s.lastRunAt) {
    console.log(`  Last run:  ${s.lastRunAt}`)
  }
  if (s.nextRunAt) {
    // Render in the schedule's own timezone beside UTC. A bare ISO string made
    // a wrong timezone invisible: the operator had to convert in their head to
    // notice the run was hours off.
    console.log(`  Next run:  ${formatNextRun(s.nextRunAt, s.timezone)}`)
  }
}
