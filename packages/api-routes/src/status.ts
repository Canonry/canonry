import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  instanceStatusDtoSchema,
  forbidden,
  IntegrationScheduleStates,
  isRefreshKind,
  isScheduleEnabled,
  refreshKinds,
  RunKinds,
  SchedulableRunKinds,
  TrafficSourceStatuses,
  TrafficSourceTypes,
  truncateUtf16,
  type IntegrationScheduleState,
  type RunKind,
  type InstanceStatusDto,
  type ProjectStatus,
  type IntegrationStatusRow,
  type McpHealth,
} from '@canonry/canonry-contracts'
import {
  adsConnections,
  allSchedules,
  doctorHealthState,
  bingTrafficDaily,
  gaDailyTotals,
  gscDailyTotals,
  gscDataWatermarks,
  projects,
  trafficSources,
} from '@canonry/canonry-db'
import type { DatabaseClient } from '@canonry/canonry-db'
import type { GoogleConnectionStore } from './google.js'
import type { BingConnectionStore } from './bing.js'
import type { Ga4CredentialStore } from './ga.js'
import { resolveProject } from './helpers.js'
import { firstDueSince, savedRunSince } from './schedule-utils.js'
import {
  gaConnection,
  gbpConnection,
  gscConnection,
  readSyncRunState,
  type Connection,
} from './doctor/checks/integration-sync.js'
import { GBP_NOTHING_TO_SYNC_ERRORS } from './doctor/checks/integration-sync.js'
import { BING_DATA_AGING_DAYS, GA_DATA_AGING_DAYS, GSC_DATA_AGING_DAYS, GSC_REPORTING_TIME_ZONE, SYNC_IDLE_DAYS, daysSinceDate } from './doctor/checks/data-freshness.js'
import { ADS_RECENT_SYNC_WARN_DAYS } from './doctor/checks/ads.js'
import { FRESH_SNAPSHOT_WARN_DAYS } from './doctor/checks/google-marketing.js'
import { RECENT_DATA_WARN_DAYS, SYNC_LAG_WARN_MS } from './doctor/checks/traffic-source.js'
import { RECENT_SYNC_WARN_DAYS as GBP_SYNC_STALE_DAYS } from './doctor/checks/gbp-auth.js'
import type { ProjectInfo } from './doctor/types.js'
import { isCloudflareDirectPush } from './traffic-recording.js'
import type { DoctorRoutesOptions } from './doctor.js'

export interface StatusRoutesOptions {
  db: DatabaseClient
  getMcpHealth?: () => McpHealth
  googleConnectionStore?: GoogleConnectionStore
  bingConnectionStore?: BingConnectionStore
  ga4CredentialStore?: Ga4CredentialStore
  getGoogleMarketingDoctorInput?: DoctorRoutesOptions['getGoogleMarketingDoctorInput']
}

function ageDays(iso: string | null): number | null {
  if (!iso) return null
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  return Math.max(0, Math.floor(ms / 86_400_000))
}

function connected(connection: Connection): connection is Extract<Connection, { state: 'connected' }> {
  return connection.state === 'connected'
}

function projectInfo(row: typeof projects.$inferSelect): ProjectInfo {
  return {
    id: row.id,
    name: row.name,
    displayName: row.displayName,
    canonicalDomain: row.canonicalDomain,
  }
}

function rowState(
  state: ReturnType<typeof readSyncRunState>,
  staleAfterDays: number | null,
  dataAge: number | null,
  dataStaleAfterDays: number | null = staleAfterDays,
  freshnessAgeDays: number | null = null,
): IntegrationStatusRow['state'] {
  if (state.repeatedFailure) return 'failing'
  if (state.latestStatus === null) return 'never-synced'
  const successAge = state.lastSuccessAt ? ageDays(state.lastSuccessAt) : null
  const runStale = staleAfterDays !== null && successAge !== null && successAge >= staleAfterDays
  const freshnessStale = staleAfterDays !== null && freshnessAgeDays !== null && freshnessAgeDays >= staleAfterDays
  if (runStale || freshnessStale || (dataStaleAfterDays !== null && dataAge !== null && dataAge >= dataStaleAfterDays)) return 'stale'
  return 'ok'
}

type ProjectScheduleRow = ReturnType<typeof loadProjectSchedules>[number]

function loadProjectSchedules(db: DatabaseClient, projectId: string) {
  return db
    .select({
      kind: allSchedules.kind,
      enabled: allSchedules.enabled,
      integrationEnabled: allSchedules.integrationEnabled,
      sourceId: allSchedules.sourceId,
      cronExpr: allSchedules.cronExpr,
      timezone: allSchedules.timezone,
      recurrence: allSchedules.recurrence,
      enabledAt: allSchedules.enabledAt,
      lastRunAt: allSchedules.lastRunAt,
      nextRunAt: allSchedules.nextRunAt,
      createdAt: allSchedules.createdAt,
    })
    .from(allSchedules)
    .where(and(
      eq(allSchedules.projectId, projectId),
      inArray(allSchedules.kind, [...refreshKinds, SchedulableRunKinds['data-refresh'], SchedulableRunKinds['traffic-sync']]),
    ))
    .all()
}

interface RowSchedule {
  state: IntegrationScheduleState
  /** The schedule that updates the source; null while none is on. */
  active: ProjectScheduleRow | null
}

function scheduleForRow(
  projectSchedules: readonly ProjectScheduleRow[],
  runKind: RunKind,
  sourceId: string | null = null,
): RowSchedule {
  const own = runKind === RunKinds['traffic-sync']
    ? projectSchedules.find(row => sourceId !== null && row.kind === SchedulableRunKinds['traffic-sync'] && row.sourceId === sourceId)
    : isRefreshKind(runKind) ? projectSchedules.find(row => row.kind === runKind) : undefined
  // A disabled individual schedule hands the job back to `data-refresh` while active.
  const bundle = isRefreshKind(runKind) ? projectSchedules.find(row => row.kind === SchedulableRunKinds['data-refresh']) : undefined
  const active = [own, bundle].find(row => row && isScheduleEnabled(row)) ?? null
  return { state: active ? IntegrationScheduleStates.on : own || bundle ? IntegrationScheduleStates.off : IntegrationScheduleStates.none, active }
}

/** The saved run comes first: it needs no cron, and a schedule that cannot run any more had one. */
function overdueSince({ active }: RowSchedule, lastSuccessAt: string | null): string | null {
  if (!active || !lastSuccessAt) return null
  const due = savedRunSince(active, lastSuccessAt) ?? firstDueSince(active, lastSuccessAt)
  return due && Date.parse(due) <= Date.now() ? due : null
}

function makeRow(
  integration: IntegrationStatusRow['integration'],
  label: string,
  runKind: RunKind,
  state: ReturnType<typeof readSyncRunState>,
  staleAfterDays: number | null,
  schedule: RowSchedule,
  dataThrough: string | null = null,
  sourceId: string | null = null,
  doctorChecks: string[] = [],
  dataStaleAfterDays: number | null = staleAfterDays,
  freshnessAt: string | null = null,
): IntegrationStatusRow {
  const age = dataThrough ? daysSinceDate(dataThrough, new Date(), integration === 'gsc' ? GSC_REPORTING_TIME_ZONE : undefined) : null
  const throughAge = age === null ? null : Math.max(0, age)
  const freshnessAge = ageDays(freshnessAt)
  return {
    integration,
    label,
    runKind,
    sourceId,
    state: rowState(state, staleAfterDays, throughAge, dataStaleAfterDays, freshnessAge),
    lastSuccessAt: state.lastSuccessAt,
    latestRunAt: state.latestRunAt,
    latestRunId: state.latestRunId,
    latestStatus: state.latestStatus,
    latestTrigger: state.latestTrigger as IntegrationStatusRow['latestTrigger'],
    consecutiveFailures: state.consecutiveFailures,
    latestError: state.latestError ? truncateUtf16(state.latestError, 300) : null,
    dataThrough,
    dataAgeDays: throughAge ?? freshnessAge,
    schedule: schedule.state,
    overdueSince: overdueSince(schedule, state.lastSuccessAt),
    doctorChecks,
  }
}

function latestDate(db: DatabaseClient, table: typeof gaDailyTotals | typeof gscDailyTotals | typeof bingTrafficDaily, projectId: string): string | null {
  const row = db.select({ date: table.date }).from(table).where(eq(table.projectId, projectId)).orderBy(desc(table.date)).limit(1).get()
  return row?.date ?? null
}

/**
 * The state of a traffic source Canonry does not pull, from the days since its
 * newest request. No sync can be late, so the doctor's recent-data window applies.
 */
function receivedTrafficState(newestAgeDays: number | null): IntegrationStatusRow['state'] {
  if (newestAgeDays === null) return 'never-synced'
  return newestAgeDays >= RECENT_DATA_WARN_DAYS ? 'stale' : 'ok'
}

/**
 * Access-log imports and a Cloudflare Worker that pushes have no sync runs, so
 * their newest request (`lastSyncedAt`) grades them. Connecting a Worker sets
 * that time before anything arrives: only a batch records the Worker's version.
 */
function receivedTrafficRow(source: typeof trafficSources.$inferSelect): IntegrationStatusRow {
  const pushed = isCloudflareDirectPush(source)
  const newestAt = pushed && source.lastWorkerVersion === null ? null : source.lastSyncedAt
  const age = ageDays(newestAt)
  return {
    integration: 'traffic',
    label: source.displayName,
    runKind: RunKinds['traffic-sync'],
    sourceId: source.id,
    state: receivedTrafficState(age),
    lastSuccessAt: null,
    latestRunAt: null,
    latestRunId: null,
    latestStatus: null,
    latestTrigger: null,
    consecutiveFailures: 0,
    latestError: null,
    dataThrough: newestAt?.slice(0, 10) ?? null,
    dataAgeDays: age,
    schedule: IntegrationScheduleStates.none,
    overdueSince: null,
    doctorChecks: pushed ? ['traffic.source.recent-data', 'traffic.source.worker-version'] : ['traffic.source.recent-data'],
  }
}

/** One row per connected integration (and traffic source), graded from stored runs and data. The answerability read shares it. */
export function projectIntegrationRows(opts: StatusRoutesOptions, project: typeof projects.$inferSelect): IntegrationStatusRow[] {
  const info = projectInfo(project)
  const ctx = {
    db: opts.db,
    project: info,
    googleConnectionStore: opts.googleConnectionStore,
    ga4CredentialStore: opts.ga4CredentialStore,
    getGoogleMarketingDoctorInput: opts.getGoogleMarketingDoctorInput,
  }
  const rows: IntegrationStatusRow[] = []
  const projectSchedules = loadProjectSchedules(opts.db, project.id)
  const gsc = gscConnection(ctx, info)
  if (connected(gsc)) {
    const watermarkRow = opts.db.select({ dataThroughDate: gscDataWatermarks.dataThroughDate }).from(gscDataWatermarks).where(eq(gscDataWatermarks.projectId, project.id)).limit(1).get()
    const state = readSyncRunState(opts.db, project.id, RunKinds['gsc-sync'], { since: gsc.since })
    const dataThrough = watermarkRow?.dataThroughDate ?? latestDate(opts.db, gscDailyTotals, project.id)
    rows.push(makeRow('gsc', 'Search Console', RunKinds['gsc-sync'], state, SYNC_IDLE_DAYS, scheduleForRow(projectSchedules, RunKinds['gsc-sync']), dataThrough, null, ['gsc.sync.recent-failures', 'data-refresh.schedule'], GSC_DATA_AGING_DAYS))
  }
  const ga = gaConnection(ctx, info)
  if (connected(ga)) {
    const state = readSyncRunState(opts.db, project.id, RunKinds['ga-sync'], { since: ga.since })
    rows.push(makeRow('ga', 'GA4', RunKinds['ga-sync'], state, SYNC_IDLE_DAYS, scheduleForRow(projectSchedules, RunKinds['ga-sync']), latestDate(opts.db, gaDailyTotals, project.id), null, ['ga.sync.recent-failures', 'data-refresh.schedule'], GA_DATA_AGING_DAYS))
  }
  const gbp = gbpConnection(ctx, info)
  if (connected(gbp)) rows.push(makeRow('gbp', 'Google Business Profile', RunKinds['gbp-sync'], readSyncRunState(opts.db, project.id, RunKinds['gbp-sync'], { nothingToSyncErrors: GBP_NOTHING_TO_SYNC_ERRORS }), GBP_SYNC_STALE_DAYS, scheduleForRow(projectSchedules, RunKinds['gbp-sync']), null, null, ['gbp.sync.recent-failures', 'data-refresh.schedule']))
  if (opts.bingConnectionStore?.getConnection(project.canonicalDomain)) {
    rows.push(makeRow('bing', 'Bing Webmaster Tools', RunKinds['bing-inspect-sitemap'], readSyncRunState(opts.db, project.id, RunKinds['bing-inspect-sitemap']), null, scheduleForRow(projectSchedules, RunKinds['bing-inspect-sitemap']), null, null, ['data-refresh.schedule']))
    // Search performance, crawl stats, sitemaps and site settings come from a
    // separate `bing-sync` run, so they get their own freshness row.
    rows.push(makeRow('bing-search', 'Bing search data', RunKinds['bing-sync'], readSyncRunState(opts.db, project.id, RunKinds['bing-sync']), SYNC_IDLE_DAYS, scheduleForRow(projectSchedules, RunKinds['bing-sync']), latestDate(opts.db, bingTrafficDaily, project.id), null, ['bing.sync.recent-failures', 'data-refresh.schedule'], BING_DATA_AGING_DAYS))
  }
  const ads = opts.db.select({ id: adsConnections.id, lastSyncedAt: adsConnections.lastSyncedAt }).from(adsConnections).where(eq(adsConnections.projectId, project.id)).limit(1).get()
  if (ads) rows.push(makeRow('ads', 'OpenAI Ads', RunKinds['ads-sync'], readSyncRunState(opts.db, project.id, RunKinds['ads-sync']), ADS_RECENT_SYNC_WARN_DAYS, scheduleForRow(projectSchedules, RunKinds['ads-sync']), null, null, ['ads.data.recent-sync', 'data-refresh.schedule'], ADS_RECENT_SYNC_WARN_DAYS, ads.lastSyncedAt))
  const marketing = opts.getGoogleMarketingDoctorInput?.(ctx)
  if (marketing?.googleAds) rows.push(makeRow('google-ads', 'Google Ads', RunKinds['google-ads-sync'], readSyncRunState(opts.db, project.id, RunKinds['google-ads-sync']), FRESH_SNAPSHOT_WARN_DAYS, scheduleForRow(projectSchedules, RunKinds['google-ads-sync']), null, null, ['google-ads.sync.recent-failures', 'data-refresh.schedule'], FRESH_SNAPSHOT_WARN_DAYS, marketing.googleAds.latestSnapshotAt))
  if (marketing?.gtm) rows.push(makeRow('gtm', 'Google Tag Manager', RunKinds['gtm-sync'], readSyncRunState(opts.db, project.id, RunKinds['gtm-sync']), FRESH_SNAPSHOT_WARN_DAYS, scheduleForRow(projectSchedules, RunKinds['gtm-sync']), null, null, ['gtm.sync.recent-failures', 'data-refresh.schedule'], FRESH_SNAPSHOT_WARN_DAYS, marketing.gtm.latestSnapshotAt))
  // A paused source is staged or replaced by another, so it stopping is not a problem.
  const sources = opts.db.select().from(trafficSources).where(and(eq(trafficSources.projectId, project.id), isNull(trafficSources.archivedAt), ne(trafficSources.status, TrafficSourceStatuses.paused))).all()
  for (const source of sources) {
    if (source.sourceType === TrafficSourceTypes['generic-log'] || isCloudflareDirectPush(source)) {
      rows.push(receivedTrafficRow(source))
      continue
    }
    const row = makeRow('traffic', source.displayName, RunKinds['traffic-sync'], readSyncRunState(opts.db, project.id, RunKinds['traffic-sync'], { sourceId: source.id }), null, scheduleForRow(projectSchedules, RunKinds['traffic-sync'], source.id), null, source.id, ['traffic.source.sync-lag', 'traffic.source.recent-data', 'traffic.source.sync-schedule'])
    const lag = source.lastSyncedAt ? Date.now() - Date.parse(source.lastSyncedAt) : Number.POSITIVE_INFINITY
    row.state = row.state === 'failing' || row.state === 'never-synced' ? row.state : lag >= SYNC_LAG_WARN_MS ? 'stale' : 'ok'
    row.dataAgeDays = null
    rows.push(row)
  }
  return rows
}

function projectStatus(opts: StatusRoutesOptions, project: typeof projects.$inferSelect): ReturnType<typeof import('@canonry/canonry-contracts').projectStatusSchema.parse> {
  const integrations = projectIntegrationRows(opts, project)
  const healthRow = opts.db.select().from(doctorHealthState).where(eq(doctorHealthState.projectId, project.id)).limit(1).get()
  const health = healthRow ? { status: healthRow.status as 'ok' | 'warn' | 'fail', code: healthRow.code, summary: healthRow.summary, checkedAt: healthRow.checkedAt, notifiedAt: healthRow.notifiedAt } : null
  const rank = { ok: 0, 'never-synced': 1, warning: 2, stale: 3, failing: 4 } as const
  const healthState = health?.status === 'fail' ? 'failing' : health?.status === 'warn' ? 'warning' : 'ok'
  const state = integrations.reduce<ProjectStatus['state']>((worst, row) => rank[row.state] > rank[worst] ? row.state : worst, healthState)
  return { project: project.name, displayName: project.displayName, state, health, integrations }
}

export async function statusRoutes(app: FastifyInstance, opts: StatusRoutesOptions) {
  app.get<{ Querystring: { project?: string; problems?: string } }>('/status', async (request: FastifyRequest<{ Querystring: { project?: string; problems?: string } }>) => {
    const requested = request.query.project
    const scopedId = request.principal?.projectId ?? request.apiKey?.projectId ?? null
    if (requested) {
      const project = resolveProject(opts.db, requested)
      if (scopedId && project.id !== scopedId) throw forbidden('This project is outside the API key scope.')
      const result = { generatedAt: new Date().toISOString(), ...(opts.getMcpHealth ? { mcp: opts.getMcpHealth() } : {}), summary: { projects: 1, ok: 0, failing: 0, warning: 0, stale: 0, neverSynced: 0 }, projects: [projectStatus(opts, project)] }
      const status = result.projects[0]!.state
      result.summary[status === 'never-synced' ? 'neverSynced' : status]++
      if (request.query.problems === 'true') result.projects = result.projects.map(item => ({ ...item, integrations: item.integrations.filter(row => row.state !== 'ok') }))
      return instanceStatusDtoSchema.parse(result)
    }
    const projectsRows = (scopedId ? opts.db.select().from(projects).where(eq(projects.id, scopedId)) : opts.db.select().from(projects)).all()
    const output: InstanceStatusDto = { generatedAt: new Date().toISOString(), ...(opts.getMcpHealth ? { mcp: opts.getMcpHealth() } : {}), summary: { projects: projectsRows.length, ok: 0, failing: 0, warning: 0, stale: 0, neverSynced: 0 }, projects: projectsRows.map(project => projectStatus(opts, project)) }
    for (const project of output.projects) {
      const key = project.state === 'never-synced' ? 'neverSynced' : project.state
      output.summary[key] = (output.summary[key] ?? 0) + 1
    }
    if (request.query.problems === 'true') output.projects = output.projects.map(project => ({ ...project, integrations: project.integrations.filter(row => row.state !== 'ok') })).filter(project => project.state !== 'ok')
    return instanceStatusDtoSchema.parse(output)
  })
}
