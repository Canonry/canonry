import { z } from 'zod'
import { formatIsoDateInTimeZone, formatTimeInTimeZone, shiftIsoCalendarDate } from './formatting.js'
import { providerNameSchema } from './provider.js'
import { hasOneScheduleTiming, oneScheduleTimingMessage } from './schedule-timing.js'

/**
 * Run kinds that can be scheduled by the project schedule system. Subset of
 * the broader `RunKinds` — only kinds that make sense as a recurring trigger.
 *
 * - `answer-visibility` — citation/mention sweep across configured providers (the original schedulable kind).
 * - `traffic-sync` — server-side traffic-source pull (Cloud Run today; future adapters slot in here too).
 * - `gbp-sync` — Google Business Profile performance + local-signal pull over the project's selected locations.
 * - `data-refresh` — refresh connected integrations without an exclusive timer.
 * - `backlinks-sync` — re-probe Common Crawl for the latest hyperlink-graph release and, when a newer rolling
 *   window is published, run the workspace-level release sync (which auto-extracts per-project backlinks for
 *   projects with `autoExtractBacklinks`). Workspace-global: no `sourceId`, no `providers`.
 * - `site-audit` — Agent Readiness: crawl the project's sitemap and audit every reachable page across the
 *   audit engine ranking factors, persisting a site-level score + per-page breakdown. No `sourceId`, no `providers`.
 * - `ads-sync` — OpenAI Advertiser API (ChatGPT ads) pull: entity snapshots + daily paid-performance
 *   rollups for the project's connected ad account. No `sourceId`, no `providers`.
 * - `seo-sync`: paid SEO data refresh, one refresh per saved SEO profile, admitted under the host's SEO
 *   spending policy. The schedule is the standing approval, so enabling one needs `seo.run`.
 *   No `sourceId`, no `providers`.
 */
/**
 * `doctor` is the only kind here that measures the instrument rather than the
 * site. Every other kind produces findings; a failure in one of them is visible
 * because the run itself fails. Instrument degradation is not: a source that
 * silently discards data, or a provider that quietly stops retrieving, still
 * reports `run.completed`. Without a scheduled health kind the checks that
 * detect those conditions only run when a human types `canonry doctor`.
 */
export const schedulableRunKindSchema = z.enum([
  'answer-visibility', 'traffic-sync', 'gbp-sync', 'data-refresh', 'backlinks-sync', 'site-audit', 'ads-sync', 'doctor', 'seo-sync',
  'gsc-sync', 'bing-inspect-sitemap', 'bing-sync', 'ga-sync', 'google-ads-sync', 'gtm-sync', 'web-analytics-sync',
])
export type SchedulableRunKind = z.infer<typeof schedulableRunKindSchema>
export const SchedulableRunKinds = schedulableRunKindSchema.enum

/** The adapter accepts independent schedules and preserves omitted enablement. */
export const INTEGRATION_SCHEDULES_HEADER = 'x-canonry-integration-schedules'

/** Refresh timers supported by servers that default omitted enabled to true. */
export function isLegacyRefreshSchedule(kind: string | undefined): boolean {
  return kind === SchedulableRunKinds['gbp-sync'] || kind === SchedulableRunKinds['ads-sync'] || kind === SchedulableRunKinds['data-refresh']
}

/** Integration jobs dispatched by data-refresh, in dispatch order. */
export const refreshKinds = [
  SchedulableRunKinds['gsc-sync'], SchedulableRunKinds['bing-sync'], SchedulableRunKinds['bing-inspect-sitemap'],
  SchedulableRunKinds['ga-sync'], SchedulableRunKinds['gbp-sync'], SchedulableRunKinds['ads-sync'],
  SchedulableRunKinds['google-ads-sync'], SchedulableRunKinds['gtm-sync'], SchedulableRunKinds['web-analytics-sync'],
] as const
export type RefreshKind = typeof refreshKinds[number]

export function isRefreshKind(kind: string): kind is RefreshKind {
  return refreshKinds.some(candidate => candidate === kind)
}

/** A refresh kind that legacy schedulers never knew, so its timer lives in integration_schedules. */
export type IndependentRefreshKind = Exclude<RefreshKind, typeof SchedulableRunKinds['gbp-sync'] | typeof SchedulableRunKinds['ads-sync']>

/** These seven kinds were unknown to legacy schedulers. GBP and OpenAI Ads already had dedicated timers.
 * It takes any string, like isRefreshKind, because it classifies stored rows and config values. */
export function isIndependentRefreshKind(kind: string): kind is IndependentRefreshKind {
  return isRefreshKind(kind) && !isLegacyRefreshSchedule(kind)
}

/** Keep unknown kinds disabled for older schedulers, which otherwise treat them as answer sweeps. */
export function isScheduleEnabled(row: { kind: string; enabled: boolean; integrationEnabled?: boolean | null }): boolean {
  return isIndependentRefreshKind(row.kind) ? row.integrationEnabled === true : row.enabled
}

/** Calendar-day recurrence in the schedule's IANA timezone, anchored to startDate. */
export const calendarRecurrenceSchema = z.object({
  everyDays: z.number().int().min(1).max(3650),
  startDate: z.string().date(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be HH:mm'),
}).strict()
export type CalendarRecurrence = z.infer<typeof calendarRecurrenceSchema>

/**
 * The weekly repeat offered beside a result: every 7 days at this time of day,
 * first due a week from now. Anchoring it to today would start a check at once
 * on a server whose clock is a little behind the caller's.
 */
export function weeklyRecurrenceFrom(now: Date, timeZone: string): CalendarRecurrence {
  const iso = now.toISOString()
  return {
    everyDays: 7,
    startDate: shiftIsoCalendarDate(formatIsoDateInTimeZone(iso, timeZone), 7),
    time: formatTimeInTimeZone(iso, timeZone),
  }
}

/**
 * The checks a scheduled Agent Readiness audit scan runs on top of the full-site crawl.
 * The defaults match a manual scan run without flags: no dead-link check, no
 * location checks, agent integration checks on. A weekly deep scan turns the
 * first two on.
 */
export const siteAuditScheduleChecksSchema = z.object({
  /** Request every internal link target and report the ones that fail. */
  checkDeadLinks: z.boolean(),
  /** Location and service-area checks. */
  includeGeo: z.boolean(),
  /** Agent integration checks (MCP server card, A2A agent card, and the like). */
  includeAgentSkills: z.boolean(),
}).strict()
export type SiteAuditScheduleChecks = z.infer<typeof siteAuditScheduleChecksSchema>

export const DEFAULT_SITE_AUDIT_SCHEDULE_CHECKS: SiteAuditScheduleChecks = Object.freeze({
  checkDeadLinks: false,
  includeGeo: false,
  includeAgentSkills: true,
})

/** A site-audit schedule's checks, filling anything unset (or a row from before the column) with the defaults. */
export function siteAuditScheduleChecks(stored: Partial<SiteAuditScheduleChecks> | null | undefined): SiteAuditScheduleChecks {
  return { ...DEFAULT_SITE_AUDIT_SCHEDULE_CHECKS, ...(stored ?? {}) }
}

// --- DTOs ---

export const scheduleDtoSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  /** Run kind dispatched when this schedule fires. Defaults to 'answer-visibility' for legacy rows. */
  kind: schedulableRunKindSchema,
  /** Empty for calendar recurrence schedules. */
  cronExpr: z.string(),
  recurrence: calendarRecurrenceSchema.nullable().optional(),
  preset: z.string().nullable().optional(),
  timezone: z.string().default('UTC'),
  enabled: z.boolean().default(true),
  providers: z.array(providerNameSchema).default([]),
  /** Traffic-source UUID for `kind === 'traffic-sync'` schedules. Null otherwise. */
  sourceId: z.string().nullable().optional(),
  /** What each scheduled scan checks, for `kind === 'site-audit'` schedules. Null otherwise. */
  siteAudit: siteAuditScheduleChecksSchema.nullable().optional(),
  lastRunAt: z.string().nullable().optional(),
  nextRunAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export type ScheduleDto = z.infer<typeof scheduleDtoSchema>

export const scheduleExpectedUpdatedAtSchema = z.string().datetime()

/**
 * The `enabledAt` a schedule write stores: when the schedule last turned on. It is kept while the
 * schedule stays enabled (a row from before the column keeps its null, read as its creation time),
 * set to `now` when the schedule is created enabled or turns on, and null while it is disabled.
 */
export function scheduleEnabledAt(previous: { enabled: boolean; enabledAt: string | null } | undefined, enabled: boolean, now: string): string | null {
  if (!enabled) return null
  if (!previous || !previous.enabled) return now
  return previous.enabledAt
}

/** Advance the schedule's compare-and-swap version even when wall time stalls or moves backwards. */
export function nextScheduleUpdatedAt(previous: string | undefined, nowMs = Date.now()): string {
  const previousMs = previous === undefined ? Number.NaN : Date.parse(previous)
  return new Date(Number.isFinite(previousMs) ? advanceScheduleTime(previousMs, nowMs) : nowMs).toISOString()
}

function advanceScheduleTime(previousMs: number, nowMs: number): number {
  return Math.max(nowMs, previousMs + 1)
}

/** Timing-only preview. It does not validate credentials, enable recurrence, or start work. */
export const schedulePreviewRequestSchema = z.object({
  preset: z.string().min(1).optional(),
  cron: z.string().min(1).optional(),
  recurrence: calendarRecurrenceSchema.optional(),
  timezone: z.string().optional().default('UTC'),
}).refine(hasOneScheduleTiming, oneScheduleTimingMessage)
export type SchedulePreviewRequest = z.infer<typeof schedulePreviewRequestSchema>
export const schedulePreviewDtoSchema = z.object({
  cronExpr: z.string(),
  recurrence: calendarRecurrenceSchema.nullable(),
  timezone: z.string(),
  nextRunAt: z.string().datetime().nullable(),
})
export type SchedulePreviewDto = z.infer<typeof schedulePreviewDtoSchema>

export const scheduleUpsertRequestSchema = z.object({
  /** Run kind. Defaults to 'answer-visibility' so existing callers don't have to change. */
  kind: schedulableRunKindSchema.optional(),
  preset: z.string().min(1).optional(),
  cron: z.string().min(1).optional(),
  recurrence: calendarRecurrenceSchema.optional(),
  timezone: z.string().optional().default('UTC'),
  // Omission preserves paused refreshes. The server supplies the creation default.
  enabled: z.boolean().optional(),
  providers: z.array(providerNameSchema).optional().default([]),
  /** Required when kind === 'traffic-sync'. Forbidden for other kinds. Validated server-side. */
  sourceId: z.string().optional(),
  /**
   * Scan checks for kind === 'site-audit' only; unset fields take the defaults.
   * Omit to keep the schedule's current checks (so enabling, pausing or moving
   * a schedule never drops them); null goes back to the defaults.
   */
  siteAudit: siteAuditScheduleChecksSchema.partial().strict().nullable().optional(),
  /**
   * Optimistic concurrency guard. A timestamp updates only that exact version;
   * null creates only while the schedule is absent. Omit for legacy behavior.
   */
  expectedUpdatedAt: scheduleExpectedUpdatedAtSchema.nullable().optional(),
}).refine(hasOneScheduleTiming, oneScheduleTimingMessage)

export type ScheduleUpsertRequest = z.infer<typeof scheduleUpsertRequestSchema>
