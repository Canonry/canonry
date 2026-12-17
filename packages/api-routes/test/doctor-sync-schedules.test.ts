import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { createClient, migrate, projects, schedules, trafficSources } from '@canonry/canonry-db'
import { CheckCategories, CheckStatuses, type CalendarRecurrence } from '@canonry/canonry-contracts'
import { SYNC_SCHEDULE_CHECKS } from '../src/doctor/checks/sync-schedules.js'
import { ALL_CHECKS, scheduledHealthCheckIds } from '../src/doctor/registry.js'
import { apiRoutes } from '../src/index.js'
import type { CheckDefinition, CheckOutput, DoctorContext, ProjectInfo } from '../src/doctor/types.js'
import type { GoogleConnectionRecord, GoogleConnectionStore } from '../src/google.js'
import type { BingConnectionRecord, BingConnectionStore } from '../src/bing.js'
import type { Ga4CredentialRecord, Ga4CredentialStore } from '../src/ga.js'

const byId = (id: string): CheckDefinition => {
  const found = SYNC_SCHEDULE_CHECKS.find(check => check.id === id)
  if (!found) throw new Error(`no check ${id}`)
  return found
}
const trafficCheck = byId('traffic.source.sync-schedule')
const dataRefreshCheck = byId('data-refresh.schedule')

// A project name that needs quoting, so every printed command is read as a shell would.
const PROJECT_NAME = 'acme site'
const QUOTED = `'${PROJECT_NAME}'`

// The config each connect route stores (`traffic.ts`), so a check reads the
// rows it will meet in production.
const SOURCE_CONFIGS = {
  'cloud-run': { gcpProjectId: 'gcp-acme', serviceName: null, location: null, authMode: 'service-account' },
  wordpress: { baseUrl: 'https://wp.acme.example', username: 'canonry' },
  vercel: { projectId: 'prj_acme', teamId: 'team_acme', environment: 'production' },
  'cloudflare-queue': {
    schemaVersion: 1, deliveryMode: 'queue-pull', workerVersion: '2026-11-01', expectedBotListVersion: '2026-11-01',
    zoneId: null, forwardPageViews: false, accountId: 'account_acme', queueId: 'queue_acme', queueName: 'canonry-acme', retentionSeconds: 86_400,
  },
  'cloudflare-direct': {
    schemaVersion: 1, deliveryMode: 'direct-push', workerVersion: '2026-11-01', expectedBotListVersion: '2026-11-01',
    zoneId: 'zone_acme', accountId: 'account_acme', forwardPageViews: false,
  },
  'generic-log': {},
} as const
type SourceKind = keyof typeof SOURCE_CONFIGS
const SOURCE_TYPE: Record<SourceKind, string> = {
  'cloud-run': 'cloud-run',
  wordpress: 'wordpress',
  vercel: 'vercel',
  'cloudflare-queue': 'cloudflare',
  'cloudflare-direct': 'cloudflare',
  'generic-log': 'generic-log',
}

const CONNECTED_AT = '2026-11-22T15:00:00.000Z'

// The connection rows each store returns, shaped like what the connect flows
// write to config.yaml (`GoogleConnectionRecord`, `BingConnectionRecord`,
// `Ga4CredentialRecord`), with fake secrets.
function googleRecord(type: 'gsc' | 'gbp' | 'ga4'): GoogleConnectionRecord {
  return {
    domain: 'acme.example', connectionType: type, propertyId: type === 'gsc' ? 'sc-domain:acme.example' : type === 'ga4' ? '123456789' : null,
    sitemapUrl: null, accessToken: 'test-access-token', refreshToken: 'test-refresh-token', tokenExpiresAt: '2026-11-22T16:00:00.000Z',
    scopes: ['https://www.googleapis.com/auth/webmasters.readonly'], createdByProjectId: null, createdAt: CONNECTED_AT, updatedAt: CONNECTED_AT,
  }
}
function googleStore(connected: ReadonlyArray<'gsc' | 'gbp' | 'ga4'>): GoogleConnectionStore {
  return {
    getConnection: (domain: string, type: 'gsc' | 'gbp' | 'ga4') => (domain === 'acme.example' && connected.includes(type) ? googleRecord(type) : undefined),
  } as unknown as GoogleConnectionStore
}
function bingStore(siteUrl: string | null): BingConnectionStore {
  const record: BingConnectionRecord = { domain: 'acme.example', apiKey: 'test-bing-key', siteUrl, createdByProjectId: null, createdAt: CONNECTED_AT, updatedAt: CONNECTED_AT }
  return { getConnection: (domain: string) => (domain === 'acme.example' ? record : undefined) } as unknown as BingConnectionStore
}
function gaServiceAccountStore(connected: boolean): Ga4CredentialStore {
  const record: Ga4CredentialRecord = {
    projectName: PROJECT_NAME, propertyId: '123456789', clientEmail: 'canonry@acme-gcp.iam.gserviceaccount.com',
    privateKey: '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n', createdAt: CONNECTED_AT, updatedAt: CONNECTED_AT,
  }
  return {
    getConnection: (projectName: string) => (connected && projectName === PROJECT_NAME ? record : undefined),
    upsertConnection: (row: Ga4CredentialRecord) => row,
    deleteConnection: () => true,
  }
}

describe('sync schedule checks', () => {
  let tmp: string
  let db: ReturnType<typeof createClient>
  let project: ProjectInfo

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-sync-schedules-'))
    db = createClient(path.join(tmp, 'test.db'))
    migrate(db)
    project = { id: crypto.randomUUID(), name: PROJECT_NAME, displayName: 'Acme', canonicalDomain: 'acme.example' }
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: project.id, name: project.name, displayName: project.displayName, canonicalDomain: project.canonicalDomain,
      country: 'US', language: 'en', providers: [], createdAt: now, updatedAt: now,
    }).run()
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  const ctx = (overrides: Partial<DoctorContext> = {}): DoctorContext => ({ db, project, ...overrides })

  function source(kind: SourceKind, status = 'connected', displayName = `Acme ${kind}`): string {
    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(trafficSources).values({
      id, projectId: project.id, sourceType: SOURCE_TYPE[kind], displayName, status,
      lastSyncedAt: '2026-11-22T15:05:00.000Z', lastCursor: null, lastError: null, lastEventIds: null,
      archivedAt: status === 'archived' ? now : null,
      configJson: { ...SOURCE_CONFIGS[kind] }, createdAt: now, updatedAt: now,
    }).run()
    return id
  }

  // The row `bindTrafficSyncSchedule` (traffic.ts) and the schedule route write.
  function schedule(
    kind: 'traffic-sync' | 'data-refresh' | 'doctor',
    args: { sourceId?: string | null; enabled?: boolean; cronExpr?: string; timezone?: string; recurrence?: CalendarRecurrence } = {},
  ) {
    const now = new Date().toISOString()
    const enabled = args.enabled ?? true
    db.insert(schedules).values({
      id: crypto.randomUUID(), projectId: project.id, kind,
      // A calendar schedule stores an empty cron beside its recurrence (`previewScheduleTiming`).
      cronExpr: args.recurrence ? '' : (args.cronExpr ?? (kind === 'traffic-sync' ? '*/30 * * * *' : '30 12 * * *')),
      recurrence: args.recurrence ?? null,
      preset: null, timezone: args.timezone ?? 'UTC', enabled, enabledAt: enabled ? now : null, providers: [],
      sourceId: args.sourceId ?? null, createdAt: now, updatedAt: now,
    }).run()
  }

  const run = async (check: CheckDefinition, context: DoctorContext = ctx()): Promise<CheckOutput> => check.run(context)

  describe('traffic.source.sync-schedule', () => {
    it('is skipped when the project has no traffic source', async () => {
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.skipped, code: 'traffic.sync-schedule.no-source' })
    })

    it('treats an archived source as gone, not paused', async () => {
      source('cloud-run', 'archived')
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.skipped, code: 'traffic.sync-schedule.no-source' })
    })

    it('is skipped when every source is paused or archived', async () => {
      source('cloud-run', 'paused')
      source('vercel', 'archived')
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.skipped, code: 'traffic.sync-schedule.no-active-source' })
    })

    it.each(['cloudflare-direct', 'generic-log'] as const)('is skipped when a %s source records the project, since it pulls nothing', async (kind) => {
      source(kind)
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.skipped, code: 'traffic.sync-schedule.push-only' })
    })

    it.each(['cloud-run', 'wordpress', 'vercel', 'cloudflare-queue'] as const)('fails a connected %s source no schedule syncs, and passes once one does', async (kind) => {
      const id = source(kind)
      schedule('doctor')

      const missing = await run(trafficCheck)
      expect(missing).toMatchObject({
        status: CheckStatuses.fail,
        code: 'traffic.sync-schedule.missing',
        remediation: `Add one: \`canonry schedule set ${QUOTED} --kind traffic-sync --source ${id} --cron "*/30 * * * *"\`.`,
        details: { schedule: null, sources: [expect.objectContaining({ id, sourceType: SOURCE_TYPE[kind], status: 'connected' })] },
      })
      expect(missing.summary).toBe(`No schedule syncs the traffic source "Acme ${kind}", so its traffic stops at its last sync (2026-11-22T15:05:00.000Z).`)
      expect(missing.alert).toEqual({
        label: 'Traffic sync not scheduled',
        line: `No schedule syncs "Acme ${kind}", so its traffic stops at its last sync.`,
        next: `Add one with \`canonry schedule set ${QUOTED} --kind traffic-sync --source ${id} --cron "*/30 * * * *"\`.`,
      })

      schedule('traffic-sync', { sourceId: id })
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.ok, code: 'traffic.sync-schedule.ok' })
    })

    it('says "never synced" for a source that has not synced yet', async () => {
      const id = source('cloud-run')
      db.update(trafficSources).set({ lastSyncedAt: null }).run()
      const result = await run(trafficCheck)
      expect(result.code).toBe('traffic.sync-schedule.missing')
      expect(result.summary).toBe('No schedule syncs the traffic source "Acme cloud-run", so it will not sync on its own (it has never synced).')
      expect(result.remediation).toContain(`--source ${id}`)
    })

    it('fails a source whose schedule is turned off, and passes once it is back on', async () => {
      const id = source('wordpress')
      schedule('traffic-sync', { sourceId: id, enabled: false })

      const result = await run(trafficCheck)
      expect(result).toMatchObject({
        status: CheckStatuses.fail,
        code: 'traffic.sync-schedule.disabled',
        summary: 'The traffic-sync schedule for "Acme wordpress" is turned off, so its traffic stops at its last sync (2026-11-22T15:05:00.000Z).',
        remediation: `Turn it back on: \`canonry schedule enable ${QUOTED} --kind traffic-sync\`.`,
        details: { schedule: expect.objectContaining({ sourceId: id, enabled: false }) },
      })
      expect(result.alert?.label).toBe('Traffic sync turned off')

      db.update(schedules).set({ enabled: true }).run()
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.ok, code: 'traffic.sync-schedule.ok' })
    })

    it('fails a turned-on schedule the scheduler can never run, and passes once its timing runs', async () => {
      const id = source('cloud-run')
      // validateCron accepts the letter O (parseInt), but the scheduler cannot read it and never registers the schedule.
      schedule('traffic-sync', { sourceId: id, cronExpr: '*/3O * * * *' })

      const result = await run(trafficCheck)
      const command = `canonry schedule set ${QUOTED} --kind traffic-sync --source ${id} --cron "*/30 * * * *"`
      expect(result).toMatchObject({
        status: CheckStatuses.fail,
        code: 'traffic.sync-schedule.invalid',
        summary: 'The traffic-sync schedule for "Acme cloud-run" has a timing the scheduler cannot run, so its traffic stops at its last sync (2026-11-22T15:05:00.000Z).',
        remediation: `Set a timing that runs: \`${command}\`.`,
      })
      expect(result.alert).toEqual({
        label: 'Traffic sync never runs',
        line: 'The schedule that syncs "Acme cloud-run" has a timing the scheduler cannot run, so its traffic stops at its last sync.',
        next: `Set a timing that runs with \`${command}\`.`,
      })

      db.update(schedules).set({ cronExpr: '*/30 * * * *' }).run()
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.ok, code: 'traffic.sync-schedule.ok' })
    })

    it.each([
      // cron-parser, which computes `nextRunAt`, reads these; node-cron, which the scheduler registers with, refuses them.
      { cronExpr: '5/15 * * * *', result: 'fail traffic.sync-schedule.invalid' },
      { cronExpr: '0 0 31 2 1', result: 'fail traffic.sync-schedule.invalid' },
      // node-cron runs hours that wrap past midnight; cron-parser refuses the range.
      { cronExpr: '*/30 22-6 * * *', result: 'ok traffic.sync-schedule.ok' },
      // The route refuses this zone, but a row written another way can hold it, and node-cron throws on it.
      { cronExpr: '*/30 * * * *', timezone: 'Not/AZone', result: 'fail traffic.sync-schedule.invalid' },
    ])('grades $cronExpr in $timezone by whether the scheduler registers it', async ({ cronExpr, timezone = 'UTC', result }) => {
      const id = source('cloud-run')
      schedule('traffic-sync', { sourceId: id, cronExpr, timezone })
      const output = await run(trafficCheck)
      expect(`${output.status} ${output.code}`).toBe(result)
    })

    it('fails when the schedule syncs another source, and keeps its timing in the fix', async () => {
      const archived = source('vercel', 'archived', 'Old Vercel')
      const id = source('cloud-run')
      schedule('traffic-sync', { sourceId: archived, cronExpr: '*/15 * * * *', timezone: 'America/New_York' })

      expect(await run(trafficCheck)).toMatchObject({
        status: CheckStatuses.fail,
        code: 'traffic.sync-schedule.other-source',
        summary: `The traffic-sync schedule syncs source ${archived}, not "Acme cloud-run", so "Acme cloud-run" stops at its last sync (2026-11-22T15:05:00.000Z).`,
        remediation: `Point it at this source: \`canonry schedule set ${QUOTED} --kind traffic-sync --source ${id} --cron '*/15 * * * *' --timezone=America/New_York\`.`,
      })

      db.update(schedules).set({ sourceId: id }).run()
      expect(await run(trafficCheck)).toMatchObject({
        status: CheckStatuses.ok,
        code: 'traffic.sync-schedule.ok',
        summary: 'The traffic-sync schedule syncs "Acme cloud-run" (*/15 * * * *, America/New_York).',
      })
    })

    it('keeps a calendar schedule\'s timing in the fix and names it once the schedule syncs the source', async () => {
      const archived = source('vercel', 'archived', 'Old Vercel')
      const id = source('cloud-run')
      schedule('traffic-sync', { sourceId: archived, recurrence: { everyDays: 2, startDate: '2026-11-01', time: '09:00' }, timezone: 'America/New_York' })

      expect(await run(trafficCheck)).toMatchObject({
        code: 'traffic.sync-schedule.other-source',
        remediation: `Point it at this source: \`canonry schedule set ${QUOTED} --kind traffic-sync --source ${id} --every-days 2 --start-date 2026-11-01 --at 09:00 --timezone=America/New_York\`.`,
      })

      db.update(schedules).set({ sourceId: id }).run()
      expect(await run(trafficCheck)).toMatchObject({
        status: CheckStatuses.ok,
        summary: 'The traffic-sync schedule syncs "Acme cloud-run" (every 2 days at 09:00, America/New_York).',
      })
    })

    it('prints the connect cadence, never the stored cron, when the scheduler refuses that cron', async () => {
      const archived = source('vercel', 'archived', 'Old Vercel')
      const id = source('cloud-run')
      // `validateCron` reads each field with parseInt, so older versions of the schedule route stored
      // this; the scheduler cannot read it, so the fix offers the connect cadence and the cron is never printed.
      schedule('traffic-sync', { sourceId: archived, cronExpr: '0$(id) * * * *' })

      const result = await run(trafficCheck)
      const command = `canonry schedule set ${QUOTED} --kind traffic-sync --source ${id} --cron "*/30 * * * *"`
      expect(result).toMatchObject({ code: 'traffic.sync-schedule.other-source', remediation: `Point it at this source: \`${command}\`.` })
      expect(result.alert?.next).toBe(`Point it here with \`${command}\`.`)

      // Control: a cron the scheduler runs keeps its timing.
      db.update(schedules).set({ cronExpr: '*/15 * * * *' }).run()
      expect((await run(trafficCheck)).remediation).toBe(
        `Point it at this source: \`canonry schedule set ${QUOTED} --kind traffic-sync --source ${id} --cron '*/15 * * * *'\`.`,
      )
    })

    it('fails a calendar schedule whose zone gives it no next run, which the scheduler registers but never fires', async () => {
      const id = source('cloud-run')
      schedule('traffic-sync', { sourceId: id, recurrence: { everyDays: 1, startDate: '2026-11-01', time: '09:00' }, timezone: 'Not/AZone' })
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.fail, code: 'traffic.sync-schedule.invalid' })

      // Control: the same recurrence in a zone the scheduler reads.
      db.update(schedules).set({ timezone: 'America/New_York' }).run()
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.ok, code: 'traffic.sync-schedule.ok' })
    })

    it('offers the connect cadence when the schedule route would refuse the stored cron', async () => {
      const archived = source('vercel', 'archived', 'Old Vercel')
      const id = source('cloud-run')
      // node-cron runs day names; `validateCron` refuses them, so a fix that kept this would fail.
      schedule('traffic-sync', { sourceId: archived, cronExpr: '0 0 * * MON' })
      expect((await run(trafficCheck)).remediation).toBe(
        `Point it at this source: \`canonry schedule set ${QUOTED} --kind traffic-sync --source ${id} --cron "*/30 * * * *"\`.`,
      )
    })

    it.each([
      // node-cron runs these. Unquoted, a shell would split each at its spaces and could expand `*` into
      // file names; the `22-6` range is one cron-parser refuses.
      { cronExpr: '0 0 * * 1#2', timezone: 'UTC', timing: "--cron '0 0 * * 1#2'" },
      { cronExpr: '*/30 22-6 * * *', timezone: 'UTC', timing: "--cron '*/30 22-6 * * *'" },
      // The route stores an offset zone. `--timezone -03:00` would read to the CLI's parser as a missing value.
      { cronExpr: '*/15 * * * *', timezone: '-03:00', timing: "--cron '*/15 * * * *' --timezone=-03:00" },
    ])('keeps $cronExpr in $timezone as the shell and the CLI read it', async ({ cronExpr, timezone, timing }) => {
      const archived = source('vercel', 'archived', 'Old Vercel')
      const id = source('cloud-run')
      schedule('traffic-sync', { sourceId: archived, cronExpr, timezone })
      expect((await run(trafficCheck)).remediation).toBe(
        `Point it at this source: \`canonry schedule set ${QUOTED} --kind traffic-sync --source ${id} ${timing}\`.`,
      )
    })

    it('asks nothing of a staged source while the connected one is scheduled', async () => {
      const recording = source('cloud-run')
      source('vercel', 'paused')
      schedule('traffic-sync', { sourceId: recording })
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.ok, code: 'traffic.sync-schedule.ok' })
    })

    it('checks a source whose last sync failed, since it still records the project', async () => {
      const id = source('vercel', 'error')
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.fail, code: 'traffic.sync-schedule.missing', details: { sources: [expect.objectContaining({ id })] } })
    })

    it('names the newest failed pull source when none is connected', async () => {
      // A replacement connected after the first source failed (a failed source holds nothing back), then failed too.
      const first = source('cloud-run', 'error', 'First Cloud Run')
      const replacement = source('wordpress', 'error', 'Replacement WordPress')
      db.update(trafficSources).set({ createdAt: '2026-11-20T10:00:00.000Z' }).where(eq(trafficSources.id, first)).run()
      db.update(trafficSources).set({ createdAt: '2026-11-25T10:00:00.000Z' }).where(eq(trafficSources.id, replacement)).run()

      const result = await run(trafficCheck)
      expect(result).toMatchObject({
        code: 'traffic.sync-schedule.missing',
        summary: 'No schedule syncs the traffic source "Replacement WordPress", so its traffic stops at its last sync (2026-11-22T15:05:00.000Z).',
        remediation: `Add one: \`canonry schedule set ${QUOTED} --kind traffic-sync --source ${replacement} --cron "*/30 * * * *"\`.`,
      })
    })

    it('asks nothing of a failed pull source once a push source records the project', async () => {
      source('cloudflare-queue', 'error')
      const direct = source('cloudflare-direct')
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.skipped, code: 'traffic.sync-schedule.push-only' })

      // Control: with the push source gone, the failed pull source records the project again.
      db.update(trafficSources).set({ status: 'archived', archivedAt: new Date().toISOString() }).where(eq(trafficSources.id, direct)).run()
      expect(await run(trafficCheck)).toMatchObject({ status: CheckStatuses.fail, code: 'traffic.sync-schedule.missing' })
    })

    it('is skipped without a project', async () => {
      expect(await run(trafficCheck, { db, project: null })).toMatchObject({ status: CheckStatuses.skipped, code: 'traffic.no-project' })
    })
  })

  describe('data-refresh.schedule', () => {
    it('is skipped when no Search Console, GA4 or Bing connection exists', async () => {
      const result = await run(dataRefreshCheck, ctx({ googleConnectionStore: googleStore(['gbp']), bingConnectionStore: bingStore(null), ga4CredentialStore: gaServiceAccountStore(false) }))
      expect(result).toMatchObject({ status: CheckStatuses.skipped, code: 'data-refresh.schedule.not-connected' })
    })

    it('is skipped as not connected when only the Google store is configured and holds nothing', async () => {
      // No Bing or GA service-account store: a deployment that never set up Bing.
      expect(await run(dataRefreshCheck, ctx({ googleConnectionStore: googleStore([]) }))).toMatchObject({
        status: CheckStatuses.skipped,
        code: 'data-refresh.schedule.not-connected',
      })
    })

    it('is skipped when the deployment has no connection stores', async () => {
      expect(await run(dataRefreshCheck)).toMatchObject({ status: CheckStatuses.skipped, code: 'data-refresh.schedule.store-unavailable' })
    })

    it.each([
      { name: 'Search Console', context: () => ({ googleConnectionStore: googleStore(['gsc']) }) },
      { name: 'GA4', context: () => ({ ga4CredentialStore: gaServiceAccountStore(true) }) },
      { name: 'GA4', context: () => ({ googleConnectionStore: googleStore(['ga4']) }) },
      { name: 'Bing', context: () => ({ bingConnectionStore: bingStore('https://acme.example/') }) },
    ])('warns when $name is connected and only a doctor schedule exists, and passes with a data-refresh schedule', async ({ name, context }) => {
      schedule('doctor')
      const result = await run(dataRefreshCheck, ctx(context()))
      expect(result).toMatchObject({
        status: CheckStatuses.warn,
        code: 'data-refresh.schedule.missing',
        summary: `No data-refresh schedule exists, so ${name} data stops at its last sync.`,
        remediation: `Add one: \`canonry schedule set ${QUOTED} --kind data-refresh --preset daily\`.`,
        details: { schedule: null },
        alert: {
          label: 'Data refresh not scheduled',
          line: `No schedule refreshes ${name}, so its data stops at the last sync.`,
          next: `Add one with \`canonry schedule set ${QUOTED} --kind data-refresh --preset daily\`.`,
        },
      })

      schedule('data-refresh')
      expect(await run(dataRefreshCheck, ctx(context()))).toMatchObject({
        status: CheckStatuses.ok,
        code: 'data-refresh.schedule.ok',
        summary: `The data-refresh schedule refreshes ${name} (30 12 * * *, UTC).`,
      })
    })

    it('names a calendar schedule\'s timing when it refreshes the data', async () => {
      schedule('data-refresh', { recurrence: { everyDays: 1, startDate: '2026-11-01', time: '06:00' } })
      expect(await run(dataRefreshCheck, ctx({ googleConnectionStore: googleStore(['gsc']) }))).toMatchObject({
        status: CheckStatuses.ok,
        summary: 'The data-refresh schedule refreshes Search Console (every day at 06:00, UTC).',
      })
    })

    it('names every connected integration', async () => {
      const result = await run(dataRefreshCheck, ctx({
        googleConnectionStore: googleStore(['gsc', 'ga4']),
        bingConnectionStore: bingStore('https://acme.example/'),
      }))
      expect(result.summary).toBe('No data-refresh schedule exists, so Search Console, GA4 and Bing data stops at its last sync.')
      expect(result.details).toMatchObject({ connected: ['gsc', 'ga4', 'bing'] })
    })

    it('warns when the data-refresh schedule is turned off, and passes once it is back on', async () => {
      schedule('data-refresh', { enabled: false })
      const context = ctx({ googleConnectionStore: googleStore(['gsc']) })
      expect(await run(dataRefreshCheck, context)).toMatchObject({
        status: CheckStatuses.warn,
        code: 'data-refresh.schedule.disabled',
        summary: 'The data-refresh schedule is turned off, so Search Console data stops at its last sync.',
        remediation: `Turn it back on: \`canonry schedule enable ${QUOTED} --kind data-refresh\`.`,
        alert: expect.objectContaining({ label: 'Data refresh turned off' }),
      })

      db.update(schedules).set({ enabled: true }).run()
      expect(await run(dataRefreshCheck, context)).toMatchObject({ status: CheckStatuses.ok, code: 'data-refresh.schedule.ok' })
    })

    it('says "their data" when the turned-off schedule refreshes several integrations', async () => {
      schedule('data-refresh', { enabled: false })
      const result = await run(dataRefreshCheck, ctx({ googleConnectionStore: googleStore(['gsc', 'ga4']), bingConnectionStore: bingStore('https://acme.example/') }))
      expect(result.alert?.line).toBe('The schedule that refreshes Search Console, GA4 and Bing is turned off, so their data stops at the last sync.')
      // Control: one integration reads "its data".
      const single = await run(dataRefreshCheck, ctx({ googleConnectionStore: googleStore(['gsc']) }))
      expect(single.alert?.line).toBe('The schedule that refreshes Search Console is turned off, so its data stops at the last sync.')
    })

    it('passes a data-refresh schedule whose hours wrap past midnight, which the scheduler runs', async () => {
      schedule('data-refresh', { cronExpr: '0 22-2 * * *' })
      expect(await run(dataRefreshCheck, ctx({ googleConnectionStore: googleStore(['gsc']) }))).toMatchObject({
        status: CheckStatuses.ok,
        code: 'data-refresh.schedule.ok',
        summary: 'The data-refresh schedule refreshes Search Console (0 22-2 * * *, UTC).',
      })
    })

    it('warns when the turned-on data-refresh schedule can never run, and passes once it can', async () => {
      // February 31 passes validateCron, and the scheduler finds no time to run it.
      schedule('data-refresh', { cronExpr: '0 6 31 2 *' })
      const context = ctx({ googleConnectionStore: googleStore(['gsc']) })
      expect(await run(dataRefreshCheck, context)).toMatchObject({
        status: CheckStatuses.warn,
        code: 'data-refresh.schedule.invalid',
        summary: 'The data-refresh schedule has a timing the scheduler cannot run, so Search Console data stops at its last sync.',
        remediation: `Set a timing that runs: \`canonry schedule set ${QUOTED} --kind data-refresh --preset daily\`.`,
        alert: {
          label: 'Data refresh never runs',
          line: 'The schedule that refreshes Search Console has a timing the scheduler cannot run, so its data stops at the last sync.',
          next: `Set a timing that runs with \`canonry schedule set ${QUOTED} --kind data-refresh --preset daily\`.`,
        },
      })

      db.update(schedules).set({ cronExpr: '0 6 * * *' }).run()
      expect(await run(dataRefreshCheck, context)).toMatchObject({ status: CheckStatuses.ok, code: 'data-refresh.schedule.ok' })
    })

    it('is skipped without a project', async () => {
      expect(await run(dataRefreshCheck, { db, project: null })).toMatchObject({ status: CheckStatuses.skipped, code: 'data-refresh.schedule.no-project' })
    })
  })

  it('registers both checks as pageable schedule checks', () => {
    for (const check of SYNC_SCHEDULE_CHECKS) {
      expect(ALL_CHECKS).toContain(check)
      expect(check.category).toBe(CheckCategories.schedules)
      expect(scheduledHealthCheckIds()).toContain(check.id)
    }
  })

})

describe('data-refresh.schedule through the doctor route', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

  it('warns while Search Console is connected with no refresh schedule, passes once the schedule route adds one, and warns again when it is turned off', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-data-refresh-route-'))
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const db = createClient(path.join(tmp, 'test.db'))
    migrate(db)
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: crypto.randomUUID(), name: 'demo', displayName: 'Demo', canonicalDomain: 'acme.example',
      country: 'US', language: 'en', providers: [], createdAt: now, updatedAt: now,
    }).run()
    const app = Fastify()
    app.register(apiRoutes, { db, skipAuth: true, googleConnectionStore: googleStore(['gsc']) })
    cleanups.push(() => { void app.close() })
    await app.ready()

    const doctor = async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/doctor?check=data-refresh.schedule' })
      expect(res.statusCode, res.payload).toBe(200)
      return res.json().checks as Array<{ id: string; status: string; code: string }>
    }
    expect(await doctor()).toEqual([expect.objectContaining({ id: 'data-refresh.schedule', status: 'warn', code: 'data-refresh.schedule.missing' })])

    const created = await app.inject({ method: 'PUT', url: '/api/v1/projects/demo/schedule', payload: { kind: 'data-refresh', preset: 'daily' } })
    expect(created.statusCode, created.payload).toBe(201)
    expect(await doctor()).toEqual([expect.objectContaining({ status: 'ok', code: 'data-refresh.schedule.ok' })])

    const disabled = await app.inject({ method: 'PUT', url: '/api/v1/projects/demo/schedule', payload: { kind: 'data-refresh', preset: 'daily', enabled: false } })
    expect(disabled.statusCode, disabled.payload).toBe(200)
    expect(await doctor()).toEqual([expect.objectContaining({ status: 'warn', code: 'data-refresh.schedule.disabled' })])
  })
})

describe('traffic.source.sync-schedule beside the traffic freshness checks', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

  it('speaks for sync lag and recent data while it fails, and steps aside once a schedule syncs the source', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-sync-schedule-supersede-'))
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const db = createClient(path.join(tmp, 'test.db'))
    migrate(db)
    const projectId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: projectId, name: 'demo', displayName: 'Demo', canonicalDomain: 'acme.example',
      country: 'US', language: 'en', providers: [], createdAt: now, updatedAt: now,
    }).run()
    // Connected and synced once, four hours ago, with nothing scheduled since: what a Cloud Run connect leaves.
    const sourceId = crypto.randomUUID()
    const syncedAt = new Date(Date.now() - 4 * 60 * 60_000).toISOString()
    db.insert(trafficSources).values({
      id: sourceId, projectId, sourceType: 'cloud-run', displayName: 'Demo Cloud Run', status: 'connected',
      lastSyncedAt: syncedAt, lastCursor: null, lastError: null, lastEventIds: null, archivedAt: null,
      configJson: { ...SOURCE_CONFIGS['cloud-run'] }, createdAt: syncedAt, updatedAt: syncedAt,
    }).run()
    const app = Fastify()
    app.register(apiRoutes, { db, skipAuth: true })
    cleanups.push(() => { void app.close() })
    await app.ready()

    const doctor = async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/projects/demo/doctor?check=traffic.source.sync-schedule,traffic.source.sync-lag,traffic.source.recent-data',
      })
      expect(res.statusCode, res.payload).toBe(200)
      const checks = res.json().checks as Array<{ id: string; status: string; code: string; details?: Record<string, unknown> }>
      return Object.fromEntries(checks.map(check => [check.id, check]))
    }

    const unscheduled = await doctor()
    expect(unscheduled['traffic.source.sync-schedule']).toMatchObject({ status: 'fail', code: 'traffic.sync-schedule.missing' })
    // One cause, one alert: the symptoms' own fixes ("shorten the sync schedule") would point at a schedule that does not exist.
    expect(unscheduled['traffic.source.sync-lag']).toMatchObject({
      status: 'skipped',
      code: 'traffic.source.sync-lag.superseded',
      details: expect.objectContaining({ supersededBy: ['traffic.source.sync-schedule'], supersededStatus: 'warn', supersededCode: 'traffic.sync-lag.behind' }),
    })
    expect(unscheduled['traffic.source.recent-data']).toMatchObject({
      status: 'skipped',
      code: 'traffic.source.recent-data.superseded',
      details: expect.objectContaining({ supersededCode: 'traffic.recent-data.stale' }),
    })

    // Control: once a schedule syncs the source, the freshness checks report their own findings again.
    const created = await app.inject({ method: 'PUT', url: '/api/v1/projects/demo/schedule', payload: { kind: 'traffic-sync', cron: '*/30 * * * *', sourceId } })
    expect(created.statusCode, created.payload).toBe(201)
    const scheduled = await doctor()
    expect(scheduled['traffic.source.sync-schedule']).toMatchObject({ status: 'ok', code: 'traffic.sync-schedule.ok' })
    expect(scheduled['traffic.source.sync-lag']).toMatchObject({ status: 'warn', code: 'traffic.sync-lag.behind' })
    expect(scheduled['traffic.source.recent-data']).toMatchObject({ status: 'warn', code: 'traffic.recent-data.stale' })
  })
  it('speaks for a Queue backlog left while nothing pulls the Queue, and steps aside once a schedule does', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-sync-schedule-backlog-'))
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const db = createClient(path.join(tmp, 'test.db'))
    migrate(db)
    const projectId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: projectId, name: 'demo', displayName: 'Demo', canonicalDomain: 'acme.example',
      country: 'US', language: 'en', providers: [], createdAt: now, updatedAt: now,
    }).run()
    // The last pull left 5,000 messages, and no schedule pulls the Queue again.
    const sourceId = crypto.randomUUID()
    const syncedAt = new Date(Date.now() - 60 * 60_000).toISOString()
    db.insert(trafficSources).values({
      id: sourceId, projectId, sourceType: 'cloudflare', displayName: 'Demo Cloudflare', status: 'connected',
      lastSyncedAt: syncedAt, lastCursor: null, lastError: null, lastEventIds: null, archivedAt: null,
      queueBacklogCount: 5_000, queueBacklogObservedAt: syncedAt,
      configJson: { ...SOURCE_CONFIGS['cloudflare-queue'] }, createdAt: syncedAt, updatedAt: syncedAt,
    }).run()
    const app = Fastify()
    app.register(apiRoutes, { db, skipAuth: true })
    cleanups.push(() => { void app.close() })
    await app.ready()

    const doctor = async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/doctor?check=traffic.source.sync-schedule,traffic.source.queue-backlog' })
      expect(res.statusCode, res.payload).toBe(200)
      const checks = res.json().checks as Array<{ id: string; status: string; code: string; details?: Record<string, unknown> }>
      return Object.fromEntries(checks.map(check => [check.id, check]))
    }

    const unscheduled = await doctor()
    expect(unscheduled['traffic.source.sync-schedule']).toMatchObject({ status: 'fail', code: 'traffic.sync-schedule.missing' })
    // Its own fix ("shorten the traffic-sync schedule interval") would point at a schedule that does not exist.
    expect(unscheduled['traffic.source.queue-backlog']).toMatchObject({
      status: 'skipped',
      code: 'traffic.source.queue-backlog.superseded',
      details: expect.objectContaining({ supersededBy: ['traffic.source.sync-schedule'], supersededStatus: 'warn', supersededCode: 'traffic.queue-backlog.remaining' }),
    })

    // Control: once a schedule pulls the Queue, the backlog check reports its own finding again.
    const created = await app.inject({ method: 'PUT', url: '/api/v1/projects/demo/schedule', payload: { kind: 'traffic-sync', cron: '*/30 * * * *', sourceId } })
    expect(created.statusCode, created.payload).toBe(201)
    const scheduled = await doctor()
    expect(scheduled['traffic.source.sync-schedule']).toMatchObject({ status: 'ok', code: 'traffic.sync-schedule.ok' })
    expect(scheduled['traffic.source.queue-backlog']).toMatchObject({ status: 'warn', code: 'traffic.queue-backlog.remaining' })
  })
})
