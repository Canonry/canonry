import crypto from 'node:crypto'
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { allSchedules, carryScheduledRefreshes, scheduledRefreshes, schedules as legacySchedules, scheduleTableForKind, seoProfiles, trafficSources, type DatabaseClient } from '@canonry/canonry-db'
import {
  ADS_WRITE_SCOPE,
  GOOGLE_MARKETING_LIVE_READ_SCOPE,
  GOOGLE_MARKETING_WRITE_SCOPE,
  INTEGRATION_SCHEDULES_HEADER,
  ProviderWorkflows,
  SEO_RUN_SCOPE,
  type ScheduleDto,
  type CalendarRecurrence,
  type ProviderName,
  type SchedulableRunKind,
  type SiteAuditScheduleChecks,
  SchedulableRunKinds,
  TrafficSourceTypes,
  isIndependentRefreshKind,
  isRefreshKind,
  isScheduleEnabled,
  siteAuditScheduleChecks,
  schedulableRunKindSchema,
  nextScheduleUpdatedAt,
  scheduleEnabledAt,
  scheduleExpectedUpdatedAtSchema,
  scheduleUpsertRequestSchema,
  schedulePreviewRequestSchema,
  scheduleVersionConflict,
  conflict,
  shellQuote,
  validationError,
  notFound,
} from '@canonry/canonry-contracts'
import { requireAdminSession, requireScope } from './auth.js'
import { resolveProject, writeAuditLog } from './helpers.js'
import { assertProviderRouteScope, invalidProviderSelections, providerRouteFamilies } from './provider-models.js'
import type { ProviderAdapterInfo } from './settings.js'
import { previewScheduleTiming } from './schedule-utils.js'

/**
 * Resolve the optional `?kind=` query into a SchedulableRunKind. Defaults to
 * 'answer-visibility' so the legacy single-schedule API surface keeps working
 * unchanged for callers that pre-date the kind dimension.
 */
function parseKindParam(raw: unknown): SchedulableRunKind {
  if (raw === undefined || raw === null || raw === '') return SchedulableRunKinds['answer-visibility']
  const parsed = schedulableRunKindSchema.safeParse(raw)
  if (!parsed.success) {
    throw validationError(`Invalid kind "${JSON.stringify(raw)}". Must be one of: ${Object.values(SchedulableRunKinds).join(', ')}`)
  }
  return parsed.data
}

function parseExpectedUpdatedAtParam(raw: unknown): string | undefined {
  if (raw === undefined) return undefined
  const parsed = scheduleExpectedUpdatedAtSchema.safeParse(raw)
  if (!parsed.success) throw validationError('Invalid expectedUpdatedAt timestamp')
  return parsed.data
}

// Stdio adapters before independent schedules reject new kinds and turn
// an omitted enabled field into true. This identifies behavior, never grants.
function legacyScheduleAdapter(request: FastifyRequest): boolean {
  return request.headers['user-agent'] === 'canonry-mcp' && request.headers[INTEGRATION_SCHEDULES_HEADER] !== 'true'
}

/** Authorize the job that this write will schedule, including a transfer back to the bundle. */
function requireRefreshAuthority(
  tx: Pick<DatabaseClient, 'select'>,
  request: FastifyRequest,
  projectId: string,
  kind: SchedulableRunKind,
  enabled: boolean,
  existing: typeof legacySchedules.$inferSelect | undefined,
): void {
  const bundle = kind === SchedulableRunKinds['data-refresh']
  const googleMarketing = bundle || kind === SchedulableRunKinds['google-ads-sync'] || kind === SchedulableRunKinds['gtm-sync']
  const openAiAds = bundle || kind === SchedulableRunKinds['ads-sync']
  if (!googleMarketing && !openAiAds) return
  if (!enabled) {
    if (bundle || !existing || !isScheduleEnabled(existing)) return
    const activeBundle = tx.select({ id: legacySchedules.id }).from(legacySchedules).where(and(
      eq(legacySchedules.projectId, projectId), eq(legacySchedules.kind, SchedulableRunKinds['data-refresh']), eq(legacySchedules.enabled, true),
    )).get()
    if (!activeBundle) return
  }
  if (googleMarketing) {
    requireAdminSession(request)
    requireScope(request, GOOGLE_MARKETING_LIVE_READ_SCOPE)
    requireScope(request, GOOGLE_MARKETING_WRITE_SCOPE)
  }
  if (openAiAds) requireScope(request, ADS_WRITE_SCOPE)
}

export interface ScheduleRoutesOptions {
  /**
   * Notification fired after a schedule is created/updated/deleted. The `kind`
   * parameter scopes the change so the host's scheduler can register or
   * remove a per-(project, kind) cron task. Hosts that pre-date the kind
   * dimension can ignore it.
   */
  onScheduleUpdated?: (action: 'upsert' | 'delete', projectId: string, kind: SchedulableRunKind) => void
  /** Valid provider names from registered adapters — used to reject unknown providers */
  validProviderNames?: string[]
  /** Adapter descriptions: route families and which workflows each route may run. */
  providerAdapters?: ProviderAdapterInfo[]
}

export async function scheduleRoutes(app: FastifyInstance, opts: ScheduleRoutesOptions) {
  const routeFamilies = providerRouteFamilies(opts.providerAdapters)
  app.post<{ Params: { name: string } }>('/projects/:name/schedule/preview', { config: { readSemantic: true } }, async (request, reply) => {
    requireScope(request, 'read')
    resolveProject(app.db, request.params.name)
    const parsed = schedulePreviewRequestSchema.safeParse(request.body)
    if (!parsed.success) throw validationError('Invalid schedule timing', { issues: parsed.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })) })
    return reply.send(previewScheduleTiming(parsed.data))
  })

  // PUT /projects/:name/schedule — create or update schedule.
  // Optional `kind` body field (or `?kind=` query) selects which run kind
  // this schedule dispatches. Defaults to 'answer-visibility' for backward
  // compatibility with callers that predate the kind dimension.
  app.put<{
    Params: { name: string }
    Querystring: { kind?: string }
    Body: { kind?: string; preset?: string; cron?: string; recurrence?: CalendarRecurrence; timezone?: string; providers?: string[]; enabled?: boolean; sourceId?: string; siteAudit?: Partial<SiteAuditScheduleChecks> | null; expectedUpdatedAt?: string | null }
  }>('/projects/:name/schedule', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const parsedBody = scheduleUpsertRequestSchema.safeParse(request.body)
    if (!parsedBody.success) {
      throw validationError('Invalid schedule payload', {
        issues: parsedBody.error.issues.map(issue => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
    }
    // Body kind takes precedence over the query string. Both default to
    // 'answer-visibility' so the legacy URL still works unchanged.
    const kind = parsedBody.data.kind ?? parseKindParam(request.query?.kind)
    const { preset, cron, recurrence, timezone, providers, enabled, sourceId, siteAudit, expectedUpdatedAt } = parsedBody.data

    // Per-kind invariants
    if (kind === SchedulableRunKinds['traffic-sync']) {
      if (!sourceId) {
        throw validationError('"sourceId" is required when kind is "traffic-sync"')
      }
      const sourceRow = app.db.select().from(trafficSources).where(eq(trafficSources.id, sourceId)).get()
      if (!sourceRow || sourceRow.projectId !== project.id) {
        throw notFound('Traffic source', sourceId)
      }
      if (sourceRow.sourceType === TrafficSourceTypes['generic-log']) {
        const remediation = 'Choose a traffic source that supports scheduled syncs.'
        throw validationError(
          `Traffic source "${sourceId}" holds imported access logs and cannot be synced on a schedule. ${remediation}`,
          { reason: 'traffic-log-source-not-pulled', sourceType: sourceRow.sourceType, remediation },
        )
      }
      if (providers && providers.length > 0) {
        throw validationError('"providers" is not valid for kind "traffic-sync"')
      }
    } else if (sourceId) {
      throw validationError(`"sourceId" is only valid when kind is "traffic-sync"`)
    }

    if (isIndependentRefreshKind(kind) && providers.length > 0) {
      // An integration sync calls no answer engine, so there is no provider to pick.
      const remediation = 'Send the schedule without providers. From the CLI: leave out --provider.'
      throw validationError(`"providers" is not valid for kind "${kind}". ${remediation}`, {
        reason: 'providers-not-applicable', kind, remediation,
      })
    }
    // backlinks-sync is workspace-global (re-probes Common Crawl): no providers.
    if (kind === SchedulableRunKinds['backlinks-sync'] && providers && providers.length > 0) {
      throw validationError('"providers" is not valid for kind "backlinks-sync"')
    }

    // site-audit (Agent Readiness) crawls the sitemap — no answer-engine providers.
    if (kind === SchedulableRunKinds['site-audit'] && providers && providers.length > 0) {
      throw validationError('"providers" is not valid for kind "site-audit"')
    }
    if (siteAudit !== undefined && kind !== SchedulableRunKinds['site-audit']) {
      throw validationError('"siteAudit" is only valid when kind is "site-audit"')
    }

    if (kind === SchedulableRunKinds['seo-sync']) {
      if (providers && providers.length > 0) {
        throw validationError('"providers" is not valid for kind "seo-sync"')
      }
      // An enabled seo-sync schedule is a standing approval to spend on the
      // paid SEO source, so it needs the same authority as a manual refresh.
      // Disabling one only stops spending and needs ordinary write access.
      if (enabled !== false) {
        requireScope(request, SEO_RUN_SCOPE)
        requireAdminSession(request)
        if (!app.db.select({ id: seoProfiles.id }).from(seoProfiles).where(eq(seoProfiles.projectId, project.id)).get()) {
          throw validationError('Save an SEO profile before scheduling SEO refreshes.')
        }
      }
    }

    // Validate provider names against registered adapters
    const validNames = opts.validProviderNames ?? []
    if (validNames.length && providers?.length) {
      const invalid = invalidProviderSelections(providers, validNames, opts.providerAdapters, ProviderWorkflows['visibility-sweep'])
      if (invalid.length) {
        throw validationError(`Invalid provider(s): ${invalid.join(', ')}. Must be one of: ${validNames.join(', ')}`, {
          invalidProviders: invalid,
          validProviders: validNames,
        })
      }
    }

    assertProviderRouteScope(request, providers ?? [], project.providers, routeFamilies)
    const schedules = scheduleTableForKind(kind)
    const mutation = app.db.transaction((tx) => {
      const existing = tx
        .select()
        .from(schedules)
        .where(and(eq(schedules.projectId, project.id), eq(schedules.kind, kind)))
        .get()
      const actualUpdatedAt = existing?.updatedAt ?? null
      if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== actualUpdatedAt) {
        throw scheduleVersionConflict(expectedUpdatedAt, actualUpdatedAt)
      }

      // Older CLI timing edits omit enabled. Resolve it against the same row
      // we authorize and update, after checking its version.
      const refresh = isRefreshKind(kind) || kind === SchedulableRunKinds['data-refresh']
      const enabledBool = enabled ?? (refresh && existing ? isScheduleEnabled(existing) : true)
      requireRefreshAuthority(tx, request, project.id, kind, enabledBool, existing)
      if (refresh && enabled && existing && !isScheduleEnabled(existing) && legacyScheduleAdapter(request)) {
        const resume = `canonry schedule enable ${shellQuote(project.name)} --kind ${kind}`
        throw conflict(`This MCP adapter defaults to enabled=true. Send enabled=false to keep the schedule paused. To resume, upgrade the adapter or run ${resume}`, {
          reason: 'legacy-mcp-resume', kind,
        })
      }
      const timing = previewScheduleTiming({ preset, cron, recurrence, timezone }, { requireFuture: enabledBool })
      const { cronExpr } = timing
      const nextRunAt = enabledBool ? timing.nextRunAt : null
      const now = nextScheduleUpdatedAt(existing?.updatedAt)
      const scheduleId = existing?.id ?? crypto.randomUUID()
      // Omitted keeps the current checks, so a client that only moves, pauses or
      // resumes the schedule never drops a deep scan; null resets to the defaults.
      const siteAuditChecks = kind !== SchedulableRunKinds['site-audit']
        ? null
        : siteAudit === undefined
          ? existing?.siteAuditChecks ?? null
          : siteAudit === null ? null : siteAuditScheduleChecks(siteAudit)
      // Only pre-upgrade GBP, Ads and combined timers keep a NULL marker.
      // They still use enabled, even when an older server edits them.
      const marker = existing ? existing.integrationEnabled : refresh ? false : null
      const values = {
        cronExpr,
        recurrence: recurrence ?? null,
        nextRunAt,
        preset: preset ?? null,
        timezone,
        providers: (providers ?? []) as ProviderName[],
        sourceId: sourceId ?? null,
        siteAuditChecks,
        enabled: !isIndependentRefreshKind(kind) && enabledBool,
        integrationEnabled: isIndependentRefreshKind(kind) ? enabledBool : marker,
        enabledAt: scheduleEnabledAt(existing && { enabled: isScheduleEnabled(existing), enabledAt: existing.enabledAt }, enabledBool, now),
        updatedAt: now,
      }

      if (existing) {
        const changed = tx.update(schedules).set(values).where(
          expectedUpdatedAt === undefined
            ? eq(schedules.id, existing.id)
            : and(eq(schedules.id, existing.id), eq(schedules.updatedAt, expectedUpdatedAt ?? existing.updatedAt)),
        ).run()
        if (changed.changes !== 1) {
          const actual = tx.select().from(schedules).where(eq(schedules.id, existing.id)).get()
          throw scheduleVersionConflict(expectedUpdatedAt ?? existing.updatedAt, actual?.updatedAt ?? null)
        }
        // A save that keeps the timer running keeps the refreshes it already
        // fired. A pause leaves them on the old version, so the queue drops them.
        if (refresh && enabledBool && isScheduleEnabled(existing)) carryScheduledRefreshes(tx, existing.id, existing.updatedAt, now)
      } else {
        const insert = tx.insert(schedules).values({
          id: scheduleId,
          projectId: project.id,
          kind,
          ...values,
          createdAt: now,
        })
        const inserted = expectedUpdatedAt === null
          ? insert.onConflictDoNothing().run()
          : insert.run()
        if (expectedUpdatedAt === null && inserted.changes !== 1) {
          const actual = tx.select().from(schedules)
            .where(and(eq(schedules.projectId, project.id), eq(schedules.kind, kind))).get()
          throw scheduleVersionConflict(null, actual?.updatedAt ?? null)
        }
      }

      // A later pause or deletion hands the job back on the next bundle
      // occurrence. Keep the old receipt so the same slot cannot be replayed.
      // The queue can mark that receipt started while its Bing job is still
      // waiting, so finish it too. The waiting claim then stops before Bing.
      const takesOver = enabledBool && isRefreshKind(kind) && (
        values.integrationEnabled !== null || tx.select({ id: legacySchedules.id }).from(legacySchedules).where(and(
          eq(legacySchedules.projectId, project.id), eq(legacySchedules.kind, SchedulableRunKinds['data-refresh']), eq(legacySchedules.integrationEnabled, false),
        )).get()
      )
      if (takesOver) {
        tx.update(scheduledRefreshes).set({ finishedAt: now }).where(and(
          eq(scheduledRefreshes.projectId, project.id), eq(scheduledRefreshes.kind, kind),
          ne(scheduledRefreshes.scheduleId, scheduleId),
          isNull(scheduledRefreshes.finishedAt),
        )).run()
      }

      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: existing ? 'schedule.updated' : 'schedule.created',
        entityType: 'schedule',
        // A scan schedule logs the checks it ends up with, so a reset to the
        // defaults is as visible as turning deep checks on.
        diff: { kind, cronExpr, preset, recurrence, timezone, providers, sourceId, ...(kind === SchedulableRunKinds['site-audit'] ? { siteAudit: siteAuditScheduleChecks(siteAuditChecks) } : {}) },
      })

      return {
        existed: existing !== undefined,
      }
    })

    opts.onScheduleUpdated?.('upsert', project.id, kind)
    // The live scheduler recomputes nextRunAt and advances updatedAt inside
    // this callback. Return that authoritative version so a client can use the
    // response's updatedAt for its next compare-and-swap.
    const schedule = app.db.select().from(schedules)
      .where(and(eq(schedules.projectId, project.id), eq(schedules.kind, kind))).get()!
    return reply.status(mutation.existed ? 200 : 201).send(formatSchedule(schedule))
  })

  // Older REST clients reject the entire list if one kind falls outside their enum.
  // An empty project returns [] rather than a 404 so discovery callers can
  // distinguish "none configured" without treating expected absence as a
  // failed resource load. The singular route below keeps its legacy contract.
  app.get<{ Params: { name: string } }>('/projects/:name/schedules', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const rows = app.db
      .select()
      .from(allSchedules)
      .where(and(eq(allSchedules.projectId, project.id), inArray(allSchedules.kind, schedulableRunKindSchema.options)))
      .orderBy(asc(allSchedules.kind))
      .all()

    reply.header('vary', INTEGRATION_SCHEDULES_HEADER)
    const listed = request.headers[INTEGRATION_SCHEDULES_HEADER] === 'true'
      ? rows
      : rows.filter(row => !isIndependentRefreshKind(row.kind))
    return reply.send(listed.map(formatSchedule))
  })

  // GET /projects/:name/schedule[?kind=...] — get one schedule.
  // Returns the single schedule matching the requested kind (default
  // 'answer-visibility'). The legacy callsite that didn't pass a kind keeps
  // working unchanged.
  app.get<{ Params: { name: string }; Querystring: { kind?: string } }>('/projects/:name/schedule', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const kind = parseKindParam(request.query?.kind)
    const schedules = scheduleTableForKind(kind)

    const schedule = app.db
      .select()
      .from(schedules)
      .where(and(eq(schedules.projectId, project.id), eq(schedules.kind, kind)))
      .get()
    if (!schedule) {
      throw notFound('Schedule', `${request.params.name} (kind=${kind})`)
    }

    return reply.send(formatSchedule(schedule))
  })

  // DELETE /projects/:name/schedule[?kind=...] — remove schedule for kind.
  app.delete<{ Params: { name: string }; Querystring: { kind?: string; expectedUpdatedAt?: string } }>('/projects/:name/schedule', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const kind = parseKindParam(request.query?.kind)
    const schedules = scheduleTableForKind(kind)
    const expectedUpdatedAt = parseExpectedUpdatedAtParam(request.query?.expectedUpdatedAt)

    app.db.transaction((tx) => {
      const schedule = tx.select().from(schedules)
        .where(and(eq(schedules.projectId, project.id), eq(schedules.kind, kind))).get()
      if (!schedule) {
        if (expectedUpdatedAt !== undefined) throw scheduleVersionConflict(expectedUpdatedAt, null)
        throw notFound('Schedule', `${request.params.name} (kind=${kind})`)
      }
      if (expectedUpdatedAt !== undefined && schedule.updatedAt !== expectedUpdatedAt) {
        throw scheduleVersionConflict(expectedUpdatedAt, schedule.updatedAt)
      }

      requireRefreshAuthority(tx, request, project.id, kind, false, schedule)
      const deleted = tx.delete(schedules).where(
        expectedUpdatedAt === undefined
          ? eq(schedules.id, schedule.id)
          : and(eq(schedules.id, schedule.id), eq(schedules.updatedAt, expectedUpdatedAt)),
      ).run()
      if (deleted.changes !== 1) {
        const actual = tx.select().from(schedules).where(eq(schedules.id, schedule.id)).get()
        throw scheduleVersionConflict(expectedUpdatedAt ?? schedule.updatedAt, actual?.updatedAt ?? null)
      }

      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: 'schedule.deleted',
        entityType: 'schedule',
        entityId: schedule.id,
        diff: { kind },
      })
    })

    opts.onScheduleUpdated?.('delete', project.id, kind)

    return reply.status(204).send()
  })
}

function formatSchedule(row: typeof legacySchedules.$inferSelect): ScheduleDto {
  return {
    id: row.id,
    projectId: row.projectId,
    kind: row.kind as SchedulableRunKind,
    cronExpr: row.cronExpr,
    recurrence: row.recurrence,
    preset: row.preset,
    timezone: row.timezone,
    enabled: isScheduleEnabled(row),
    providers: row.providers,
    sourceId: row.sourceId,
    siteAudit: row.kind === SchedulableRunKinds['site-audit'] ? siteAuditScheduleChecks(row.siteAuditChecks) : null,
    lastRunAt: row.lastRunAt,
    nextRunAt: row.nextRunAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}
