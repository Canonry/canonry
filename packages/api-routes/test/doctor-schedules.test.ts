import { eq, inArray } from 'drizzle-orm'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { CalendarRecurrence } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  adsConnections, auditLog, gaDailyTotals, gbpLocations, gscDailyTotals, integrationSchedules, projects, schedules, trafficSources, type DatabaseClient,
} from '@canonry/canonry-db'
import type { BingConnectionStore } from '../src/bing.js'
import type { GoogleMarketingDoctorInput } from '../src/doctor/checks/google-marketing.js'
import { apiRoutes, type GoogleConnectionStore } from '../src/index.js'
import type { CloudflareTrafficCredentialStore } from '../src/traffic.js'

const STORED_AT = '2026-03-01T00:00:00.000Z'
/** Each row was edited after it was created, so a printed version names this one. */
const EDITED_AT = '2026-03-08T09:30:00.000Z'
const matchStep = 'Change a field so some time matches: the scheduler runs a cron only on days that match both its day of month and its day of week, and only at times that exist in its timezone.'
const formatStep = 'Separate its five fields with single spaces, and write each as `*`, a number, a range (`1-5`) or a list (`1,15`), with a step only after `*` or a range (`*/15`), on dates that exist.'
const timezoneStep = 'Use an IANA timezone name, such as `UTC` or `America/New_York`.'

let db: DatabaseClient
let app: FastifyInstance
/** The integrations connected for `example.test`. */
let connected: Set<'gsc' | 'ga4' | 'bing'>
/** What Google Ads and Tag Manager last stored for it. */
let marketing: GoogleMarketingDoctorInput
/** Bing connects with an API key or with a sign-in. */
const bingKey = { apiKey: 'test-bing-key' }
const bingSignIn = { oauth: { grantId: 'grant', accountKey: 'account', accessToken: 'access', refreshToken: 'refresh', tokenExpiresAt: STORED_AT } }
let bingAccess: typeof bingKey | typeof bingSignIn

const googleConnectionStore: GoogleConnectionStore = {
  listConnections: () => [],
  getConnection: (domain, connectionType) => (domain === 'example.test' && connectionType !== 'gbp' && connected.has(connectionType)
    ? { domain, connectionType, propertyId: 'sc-domain:example.test', createdAt: STORED_AT, updatedAt: STORED_AT }
    : undefined),
  upsertConnection: connection => connection,
  updateConnection: () => undefined,
  deleteConnection: () => false,
}
const bingConnectionStore: BingConnectionStore = {
  getConnection: domain => (domain === 'example.test' && connected.has('bing')
    ? { domain, ...bingAccess, siteUrl: 'https://example.test/', createdAt: STORED_AT, updatedAt: STORED_AT }
    : undefined),
  upsertConnection: connection => connection,
  updateConnection: () => undefined,
  deleteConnection: () => false,
}
/** What a source `connectQueue` stores and its credential agree on. */
const QUEUE = {
  workerVersion: '2026-11-01', expectedBotListVersion: '2026-11-01', zoneId: null, accountId: 'account', queueId: 'queue', queueName: 'canonry', retentionSeconds: 86_400,
}
const cloudflareTrafficCredentialStore: CloudflareTrafficCredentialStore = {
  getConnection: () => undefined,
  getConnectionBySourceId: sourceId => ({ ...QUEUE, projectName: 'example', sourceId, deliveryMode: 'queue-pull', apiToken: 'test-token', createdAt: STORED_AT, updatedAt: STORED_AT }),
  upsertConnection: connection => connection,
  deleteConnection: () => false,
}

beforeEach(async () => {
  db = createTestDatabase()
  for (const name of ['example', 'quiet']) {
    db.insert(projects).values({
      id: name, name, displayName: name, canonicalDomain: `${name}.test`,
      country: 'US', language: 'en', createdAt: STORED_AT, updatedAt: STORED_AT,
    }).run()
  }
  connected = new Set()
  marketing = { googleAds: null, gtm: null }
  bingAccess = bingKey
  app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true, googleConnectionStore, bingConnectionStore, cloudflareTrafficCredentialStore, getGoogleMarketingDoctorInput: () => marketing })
  await app.ready()
})

afterEach(async () => {
  await app.close()
  db.$client.close()
})

/** A schedule row as an older version saved it, before the writers refused crons the scheduler cannot run. */
function stored(projectId: string, kind: string, cronExpr: string, timezone: string, extra: { enabled?: boolean; recurrence?: CalendarRecurrence | null; sourceId?: string } = {}) {
  db.insert(schedules).values({
    id: `${projectId}-${kind}`, projectId, kind, cronExpr, timezone, recurrence: extra.recurrence ?? null, sourceId: extra.sourceId ?? null,
    enabled: extra.enabled ?? true, enabledAt: STORED_AT, providers: [], createdAt: STORED_AT, updatedAt: EDITED_AT,
  }).run()
}

/** A connected source that pulls Cloudflare's Queue, as its connect stores it, with its last sync. */
function connectQueue(id: string, lastSyncedAt: string, backlog = 0, extra: { displayName?: string; status?: string } = {}) {
  db.insert(trafficSources).values({
    id, projectId: 'example', sourceType: 'cloudflare', displayName: extra.displayName ?? 'Example Queue', status: extra.status ?? 'connected', lastSyncedAt,
    queueBacklogCount: backlog, queueBacklogObservedAt: lastSyncedAt, createdAt: STORED_AT, updatedAt: STORED_AT,
    configJson: { ...QUEUE, schemaVersion: 1, deliveryMode: 'queue-pull', forwardPageViews: false },
  }).run()
}

type Check = { id: string; status: string; code: string } & Record<string, unknown>

async function read(project: string, ids: readonly string[]): Promise<Record<string, Check>> {
  const response = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/doctor?check=${ids.join(',')}` })
  expect(response.statusCode, response.body).toBe(200)
  return Object.fromEntries(response.json<{ checks: Check[] }>().checks.map(check => [check.id, check]))
}
const grade = async (project: string) => (await read(project, ['schedules.cron.runnable']))['schedules.cron.runnable']
const TRAFFIC = 'traffic.source.sync-schedule'
const REFRESH = 'data-refresh.schedule'

async function putSchedule(payload: Record<string, unknown>) {
  const response = await app.inject({ method: 'PUT', url: '/api/v1/projects/example/schedule', payload })
  expect(response.statusCode, response.body).toBeLessThan(300)
}

/** `schedule remove` as the check prints it: with the version the row had then. */
const removeSchedule = (kind: string) => app.inject({ method: 'DELETE', url: `/api/v1/projects/example/schedule?kind=${kind}&expectedUpdatedAt=${encodeURIComponent(EDITED_AT)}` })

it('warns about each stored schedule the scheduler cannot run until its named fix is applied', async () => {
  stored('example', 'answer-visibility', '0 0 1-7 * 1#5', 'UTC')
  stored('example', 'gbp-sync', '5/15 * * * *', 'UTC')
  stored('example', 'data-refresh', '30 12 * * *', 'UTC')
  // Graded elsewhere or not due to run: the SEO refresh check grades its own
  // cron, a paused schedule never runs, and a calendar row has no cron.
  stored('example', 'seo-sync', '0 0 1-7 * 1#5', 'UTC')
  stored('example', 'site-audit', '0 6 31 2 *', 'UTC', { enabled: false })
  stored('example', 'ads-sync', '', 'UTC', { recurrence: { everyDays: 7, startDate: '2026-03-02', time: '06:00' } })

  // In zones the scheduler knows, each can be paused, so nothing offers a remove or names a zone.
  expect((await grade('example'))!.remediation).toBe("Each schedule's reason is in details, which the doctor prints with `--format json`. Set each again with `canonry schedule set example --kind <kind> --cron <expr>`, or pause each with `canonry schedule disable example --kind <kind>`.")
  stored('example', 'backlinks-sync', '0 3 * * *', 'Mars/Olympus_Mons')

  expect(await grade('example')).toMatchObject({
    status: 'warn',
    code: 'schedules.cron.unrunnable',
    summary: 'The scheduler cannot run 3 enabled schedules, so they never start: answer-visibility, backlinks-sync, gbp-sync.',
    remediation: "Each schedule's reason and updatedAt are in details, which the doctor prints with `--format json`. Set each again with `canonry schedule set example --kind <kind> --cron <expr> --timezone <tz>`, or pause each with `canonry schedule disable example --kind <kind>`; one in an unknown timezone can be paused only once it is set again with a zone, or removed with `canonry schedule remove example --kind <kind> --expected-updated-at <updatedAt>`.",
    details: {
      checked: 4,
      schedules: [
        { kind: 'answer-visibility', cron: '0 0 1-7 * 1#5', timezone: 'UTC', reason: 'cron-never-runs', message: `Cron \`0 0 1-7 * 1#5\` never runs in UTC: no time matches all of its fields. ${matchStep}` },
        { kind: 'backlinks-sync', cron: '0 3 * * *', timezone: 'Mars/Olympus_Mons', reason: 'timezone-unknown', message: `The scheduler does not know the timezone \`Mars/Olympus_Mons\` of cron \`0 3 * * *\`. ${timezoneStep}` },
        { kind: 'gbp-sync', cron: '5/15 * * * *', timezone: 'UTC', reason: 'cron-unreadable', message: `The scheduler cannot read the minute field \`5/15\` in cron \`5/15 * * * *\`. ${formatStep}` },
      ],
    },
    alert: {
      label: 'Schedule never runs',
      line: 'The scheduler cannot run 3 schedules, so they never start.',
      next: 'Set each again with `canonry schedule set example --kind <kind> --cron <expr> --timezone <tz>`.',
    },
  })

  // The two fixes it names, as the CLI sends them: `schedule set` with a cron
  // the scheduler runs, and `schedule disable`, which resends the stored cron.
  await putSchedule({ kind: 'answer-visibility', cron: '0 0 1-7 * 1', timezone: 'UTC' })
  await putSchedule({ kind: 'gbp-sync', cron: '5/15 * * * *', timezone: 'UTC', enabled: false, expectedUpdatedAt: EDITED_AT })
  // Pausing resends the stored zone, which the route refuses when the scheduler
  // does not know it, so with only such rows left the check offers no pause.
  stored('example', 'doctor', '0 4 * * *', 'Not/AZone')
  const zones = await grade('example')
  expect(zones).toMatchObject({ status: 'warn', summary: 'The scheduler cannot run 2 enabled schedules, so they never start: backlinks-sync, doctor.' })
  expect(zones!.remediation).toContain('or remove each with `canonry schedule remove example --kind <kind> --expected-updated-at <updatedAt>`.')
  expect(zones!.remediation).not.toContain('schedule disable')
  const pause = await app.inject({ method: 'PUT', url: '/api/v1/projects/example/schedule', payload: { kind: 'doctor', cron: '0 4 * * *', timezone: 'Not/AZone', enabled: false, expectedUpdatedAt: EDITED_AT } })
  expect(pause.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: 'Invalid timezone: Not/AZone' } })
  expect((await removeSchedule('doctor')).statusCode).toBe(204)
  expect(await grade('example')).toMatchObject({
    status: 'warn',
    code: 'schedules.cron.unrunnable',
    summary: 'The scheduler cannot run the backlinks-sync schedule (cron `0 3 * * *` in Mars/Olympus_Mons), so it never starts.',
    remediation: `The scheduler does not know the timezone \`Mars/Olympus_Mons\` of cron \`0 3 * * *\`. ${timezoneStep} Then set it again with \`canonry schedule set example --kind backlinks-sync --cron <expr> --timezone <tz>\`, or remove it with \`canonry schedule remove example --kind backlinks-sync --expected-updated-at ${EDITED_AT}\`.`,
    details: { checked: 3, schedules: [{ kind: 'backlinks-sync', reason: 'timezone-unknown', updatedAt: EDITED_AT }] },
    alert: { line: 'The scheduler cannot run the backlinks-sync schedule, so it never starts.', next: 'Set it again with `canonry schedule set example --kind backlinks-sync --cron <expr> --timezone <tz>`.' },
  })

  await putSchedule({ kind: 'backlinks-sync', cron: '0 3 * * *', timezone: 'UTC' })
  // The remove printed above, run late from an old alert, keeps the repaired row.
  const late = await removeSchedule('backlinks-sync')
  expect(late.statusCode).toBe(409)
  expect(late.json()).toMatchObject({ error: { code: 'SCHEDULE_VERSION_CONFLICT' } })
  expect(await grade('example')).toEqual(expect.objectContaining({
    status: 'ok',
    code: 'schedules.cron.ok',
    // The SEO check still grades the seo-sync row stored at the start, so the pass names it.
    summary: 'All 3 enabled cron schedules checked here can run. The seo-sync schedule has its own check, seo.data.recent-refresh.',
    details: { checked: 3, gradedElsewhere: [{ kind: 'seo-sync', check: 'seo.data.recent-refresh' }] },
  }))
})

it('skips a project with no enabled cron schedule to grade', async () => {
  stored('quiet', 'answer-visibility', '0 0 1-7 * 1#5', 'UTC', { enabled: false })
  expect(await grade('quiet')).toMatchObject({ status: 'skipped', code: 'schedules.cron.none', summary: 'No enabled cron schedule to check.' })
  // The SEO check grades an enabled seo-sync row.
  stored('quiet', 'seo-sync', '5/15 * * * *', 'UTC')
  expect(await grade('quiet')).toMatchObject({
    status: 'skipped',
    code: 'schedules.cron.none',
    summary: 'No enabled cron schedule to check here. The seo-sync schedule has its own check, seo.data.recent-refresh.',
  })
  // Control: the same project with one enabled cron is graded.
  const created = await app.inject({ method: 'PUT', url: '/api/v1/projects/quiet/schedule', payload: { kind: 'bing-sync', cron: '0 */6 * * *' } })
  expect(created.statusCode, created.body).toBe(201)
  expect(await grade('quiet')).toMatchObject({
    status: 'ok',
    code: 'schedules.cron.ok',
    summary: 'The enabled cron schedule checked here can run. The seo-sync schedule has its own check, seo.data.recent-refresh.',
  })
})

it('reports an unrunnable sync schedule once, by its own check while something needs it', async () => {
  const codes = async () => {
    const checks = await read('example', ['schedules.cron.runnable', TRAFFIC, REFRESH])
    const cron = checks['schedules.cron.runnable']!.details as { schedules?: Array<{ kind: string }> } | undefined
    return { cron: cron?.schedules?.map(row => row.kind) ?? [], traffic: checks[TRAFFIC]!.code, refresh: checks[REFRESH]!.code }
  }
  stored('example', 'traffic-sync', '5/15 * * * *', 'UTC', { sourceId: 'queue' })
  stored('example', 'data-refresh', '0 0 1-7 * 1#5', 'UTC')
  // Nothing is connected for either to sync, so only the general check reports them.
  expect(await codes()).toEqual({ cron: ['data-refresh', 'traffic-sync'], traffic: 'traffic.sync-schedule.no-source', refresh: 'data-refresh.schedule.not-connected' })

  connectQueue('queue', STORED_AT)
  connected.add('gsc')
  expect(await codes()).toEqual({ cron: [], traffic: 'traffic.sync-schedule.invalid', refresh: 'data-refresh.schedule.invalid' })
  expect((await grade('example'))?.summary).toBe('No enabled cron schedule to check here. The data-refresh and traffic-sync schedules have their own checks: data-refresh.schedule and traffic.source.sync-schedule.')

  // Search Console leaves the combined refresh for its own schedule, so nothing needs the combined one. Neither can run.
  await putSchedule({ kind: 'gsc-sync', cron: '0 6 * * *' })
  db.update(integrationSchedules).set({ cronExpr: '5/15 * * * *' }).run()
  expect(await codes()).toEqual({ cron: ['data-refresh', 'gsc-sync'], traffic: 'traffic.sync-schedule.invalid', refresh: 'data-refresh.schedule.own-schedules' })
})

it('fails a traffic source nothing syncs again, in place of the checks its data trips later, until somebody turns its schedule off', async () => {
  // As its connect and one pull left it four hours ago, with 5,000 messages still waiting.
  const lastSyncedAt = new Date(Date.now() - 4 * 60 * 60_000).toISOString()
  connectQueue('queue', lastSyncedAt, 5_000)
  const later = { 'traffic.source.sync-lag': 'traffic.sync-lag.behind', 'traffic.source.recent-data': 'traffic.recent-data.stale', 'traffic.source.queue-backlog': 'traffic.queue-backlog.remaining' }
  const command = 'canonry schedule set example --kind traffic-sync --source queue --cron "*/30 * * * *"'
  const unscheduled = await read('example', [TRAFFIC, ...Object.keys(later)])
  expect(unscheduled[TRAFFIC]).toMatchObject({
    status: 'fail',
    code: 'traffic.sync-schedule.missing',
    summary: `No schedule syncs the traffic source "Example Queue", so its traffic stops at its last sync (${lastSyncedAt}).`,
    remediation: `Add one: \`${command}\`.`,
    alert: {
      label: 'Traffic sync not scheduled',
      line: 'No schedule syncs "Example Queue", so its traffic stops at its last sync.',
      next: `Add one with \`${command}\`.`,
    },
  })
  // Their own fixes shorten a schedule that does not exist yet.
  for (const [id, supersededCode] of Object.entries(later)) {
    expect(unscheduled[id]).toMatchObject({ status: 'skipped', code: `${id}.superseded`, details: { supersededBy: [TRAFFIC], supersededCode } })
  }
  // Traffic already lost stays reported beside it: no schedule brings that back.
  db.update(trafficSources).set({ skippedThroughAt: STORED_AT }).run()
  expect(await read('example', [TRAFFIC, 'traffic.source.sync-lag'])).toMatchObject({
    [TRAFFIC]: { status: 'fail' }, 'traffic.source.sync-lag': { status: 'fail', code: 'traffic.sync-lag.unrecovered-skip' },
  })
  db.update(trafficSources).set({ skippedThroughAt: null }).run()

  await putSchedule({ kind: 'traffic-sync', cron: '*/30 * * * *', sourceId: 'queue' })
  const scheduled = await read('example', [TRAFFIC, ...Object.keys(later)])
  expect(scheduled[TRAFFIC]).toMatchObject({ status: 'ok', code: 'traffic.sync-schedule.ok', summary: 'The traffic-sync schedule syncs "Example Queue" (*/30 * * * *, UTC).' })
  for (const [id, code] of Object.entries(later)) expect(scheduled[id]).toMatchObject({ status: 'warn', code })

  // Turning it off is somebody's choice, so the old data that follows is too: each check says so, and none alerts.
  await putSchedule({ kind: 'traffic-sync', cron: '*/30 * * * *', sourceId: 'queue', enabled: false })
  const paused = await read('example', [TRAFFIC, ...Object.keys(later)])
  const turnOn = 'To turn it back on: `canonry schedule enable example --kind traffic-sync`.'
  expect(paused[TRAFFIC]).toMatchObject({
    status: 'skipped',
    code: 'traffic.sync-schedule.disabled',
    summary: `The traffic-sync schedule for "Example Queue" is turned off, so its traffic stops at its last sync (${lastSyncedAt}).`,
    remediation: turnOn,
    details: { scheduleOff: { kind: 'traffic-sync' } },
  })
  const aside = { 'traffic.source.sync-lag': 'traffic.sync-lag.schedule-off', 'traffic.source.recent-data': 'traffic.recent-data.schedule-off', 'traffic.source.queue-backlog': 'traffic.queue-backlog.schedule-off' }
  for (const [id, code] of Object.entries(aside)) {
    expect(paused[id]).toMatchObject({
      status: 'skipped',
      code,
      summary: 'The traffic-sync schedule for "Example Queue" is turned off, so its traffic stops at its last sync.',
      remediation: turnOn,
      details: { scheduleOff: { kind: 'traffic-sync', finding: { status: 'warn', code: later[id as keyof typeof later] } } },
    })
    expect(paused[id]).not.toHaveProperty('alert')
  }
  // Traffic already lost still fails while the schedule is off: turning it back on does not bring that back.
  db.update(trafficSources).set({ skippedThroughAt: STORED_AT }).run()
  const withGap = await read('example', Object.keys(later))
  expect(withGap['traffic.source.sync-lag']).toMatchObject({ status: 'fail', code: 'traffic.sync-lag.unrecovered-skip' })
  expect(withGap['traffic.source.recent-data']?.code).toBe('traffic.recent-data.schedule-off')
  db.update(trafficSources).set({ skippedThroughAt: null }).run()

  // Back on with the same old data, every finding returns.
  await putSchedule({ kind: 'traffic-sync', cron: '*/30 * * * *', sourceId: 'queue', enabled: true })
  const resumed = await read('example', Object.keys(later))
  for (const [id, code] of Object.entries(later)) expect(resumed[id]).toMatchObject({ status: 'warn', code })
})

it('sets old traffic data aside only for the source whose schedule somebody turned off', async () => {
  const lastSyncedAt = new Date(Date.now() - 4 * 60 * 60_000).toISOString()
  const checks = [TRAFFIC, 'traffic.source.sync-lag', 'traffic.source.recent-data', 'traffic.source.queue-backlog']
  const codes = async () => {
    const graded = await read('example', checks)
    return checks.map(id => graded[id]!.code)
  }
  const aside = ['traffic.sync-schedule.disabled', 'traffic.sync-lag.schedule-off', 'traffic.recent-data.schedule-off', 'traffic.queue-backlog.schedule-off']
  const reported = ['traffic.sync-schedule.disabled', 'traffic.sync-lag.behind', 'traffic.recent-data.stale', 'traffic.queue-backlog.remaining']
  // A cutover, as `traffic activate` makes it: the project's one traffic-sync schedule moves with it, still off.
  const activate = async (id: string) => {
    const response = await app.inject({ method: 'POST', url: `/api/v1/projects/example/traffic/sources/${id}/activate` })
    expect(response.statusCode, response.body).toBe(200)
    expect(db.select().from(schedules).get()).toMatchObject({ sourceId: id, enabled: false })
  }
  const pause = (sourceId: string) => putSchedule({ kind: 'traffic-sync', cron: '*/30 * * * *', sourceId, enabled: false })

  connectQueue('first', lastSyncedAt, 5_000, { displayName: 'First Queue' })
  connectQueue('second', lastSyncedAt, 5_000, { displayName: 'Second Queue', status: 'paused' })
  await pause('first')
  // Newer entries that are no save of this schedule: another project's, another kind's, another entity's, and one nothing can read.
  const newer = { projectId: 'example', actor: 'api', action: 'schedule.updated', entityType: 'schedule', createdAt: new Date(Date.now() + 60 * 60_000).toISOString() }
  db.insert(auditLog).values([
    { ...newer, id: 'other-project', projectId: 'quiet', diff: '{"kind":"traffic-sync","sourceId":"second"}' },
    { ...newer, id: 'other-kind', diff: '{"kind":"data-refresh","sourceId":null}' },
    { ...newer, id: 'other-entity', entityType: 'run', diff: '{"kind":"traffic-sync","sourceId":"second"}' },
    { ...newer, id: 'unreadable', diff: '{' },
  ]).run()
  expect(await codes()).toEqual(aside)

  // Nobody turned it off for the source it moved to, so that source's old data is still reported.
  await activate('second')
  expect(await codes()).toEqual(reported)
  expect((await read('example', [TRAFFIC]))[TRAFFIC]).toMatchObject({
    status: 'skipped',
    summary: `The traffic-sync schedule was turned off before it moved to "Second Queue", so its traffic stops at its last sync (${lastSyncedAt}).`,
    remediation: 'To turn it back on: `canonry schedule enable example --kind traffic-sync`. To keep it off for this source too, which also quiets its data checks: `canonry schedule disable example --kind traffic-sync`.',
    details: { turnedOffFor: 'first' },
  })
  // The route saves neither an unknown zone nor a calendar it cannot read, so beside one no disable is offered.
  const moved = db.select().from(schedules).get()!
  for (const broken of [{ timezone: 'Mars/Olympus_Mons' }, { recurrence: { everyDays: 0, startDate: '2026-11-01', time: '09:00' } }]) {
    const { cronExpr: cron, timezone, recurrence } = { ...moved, ...broken }
    const disable = await app.inject({ method: 'PUT', url: '/api/v1/projects/example/schedule', payload: { kind: 'traffic-sync', timezone, sourceId: 'second', enabled: false, ...(recurrence ? { recurrence } : { cron }) } })
    expect(disable.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    db.update(schedules).set(broken).run()
    const { remediation } = (await read('example', [TRAFFIC]))[TRAFFIC]!
    expect(remediation).toContain('To turn it back on')
    expect(remediation).not.toContain('schedule disable')
    db.update(schedules).set(moved).run()
  }
  // Back on the first source, the pause is the one somebody chose.
  await activate('first')
  expect(await codes()).toEqual(aside)
  // A calendar that is not JSON breaks the schedule's own check only. No command turns that schedule on or off, so it sets nothing aside.
  db.$client.exec(`UPDATE schedules SET recurrence = '{'`)
  expect(await codes()).toEqual([`${TRAFFIC}.runtime-error`, ...reported.slice(1)])
  db.$client.exec('UPDATE schedules SET recurrence = NULL')
  // The disable printed above, as the CLI sends it, chooses it for the second source too.
  await activate('second')
  await pause('second')
  // Of two saves in one millisecond, the later one counts.
  db.update(auditLog).set({ createdAt: STORED_AT }).run()
  expect(await codes()).toEqual(aside)

  // A source that is not on this schedule keeps its own finding: the first one's last sync failed, and it still lags.
  db.update(trafficSources).set({ status: 'error' }).where(eq(trafficSources.id, 'first')).run()
  const lag = (await read('example', ['traffic.source.sync-lag']))['traffic.source.sync-lag']
  expect(lag).toMatchObject({ status: 'warn', code: 'traffic.sync-lag.behind', summary: expect.stringContaining('1 traffic source(s) are more than 3h 0m behind: First Queue') })
  // It cannot sync beside a connected source, so the project's traffic is still old because of the schedule.
  expect((await read('example', ['traffic.source.recent-data']))['traffic.source.recent-data']?.code).toBe('traffic.recent-data.schedule-off')
  db.delete(trafficSources).where(eq(trafficSources.id, 'first')).run()

  // With no record of who turned it off, nothing says the schedule moved, so it reads as their choice.
  db.delete(auditLog).run()
  expect(await codes()).toEqual(aside)
  // A Worker pushes to a direct-push source, so no schedule explains its silence.
  db.update(trafficSources).set({ configJson: { ...QUEUE, schemaVersion: 1, deliveryMode: 'direct-push', forwardPageViews: false } }).run()
  expect((await read('example', ['traffic.source.recent-data']))['traffic.source.recent-data']).toMatchObject({ status: 'warn', code: 'traffic.recent-data.stale' })
})

it('keeps a stored traffic timing in the fix only when the schedule route saves it again', async () => {
  connectQueue('queue', STORED_AT)
  const everyOtherDay = { everyDays: 2, startDate: '2026-11-01', time: '09:00' }
  const connectCadence = '--cron "*/30 * * * *"'
  for (const { cron = '', timezone = 'UTC', recurrence = null, runs, resaves, timing } of [
    { cron: '*/15 * * * *', timezone: 'America/New_York', runs: true, resaves: true, timing: "--cron '*/15 * * * *' --timezone=America/New_York" },
    // Hours that wrap past midnight, which the next-run parser refuses, in a zone the CLI would read as a flag without the `=`.
    { cron: '*/30 22-6 * * *', timezone: '-03:00', runs: true, resaves: true, timing: "--cron '*/30 22-6 * * *' --timezone=-03:00" },
    { recurrence: everyOtherDay, runs: true, resaves: true, timing: '--every-days 2 --start-date 2026-11-01 --at 09:00' },
    { recurrence: everyOtherDay, timezone: 'America/New_York', runs: true, resaves: true, timing: '--every-days 2 --start-date 2026-11-01 --at 09:00 --timezone=America/New_York' },
    // The scheduler runs a day name, but the route refuses it.
    { cron: '0 0 * * MON', runs: true, resaves: false, timing: connectCadence },
    // An older route stored text the scheduler cannot read. No command repeats it.
    { cron: '0$(id) * * * *', runs: false, resaves: false, timing: connectCadence },
    // The CLI resends the stored zone unless the command names one.
    { cron: '*/15 * * * *', timezone: 'Mars/Olympus_Mons', runs: false, resaves: false, timing: `${connectCadence} --timezone=UTC` },
    { recurrence: everyOtherDay, timezone: 'Mars/Olympus_Mons', runs: false, resaves: false, timing: `${connectCadence} --timezone=UTC` },
  ]) {
    const label = `${cron || 'calendar'} in ${timezone}`
    const set = `canonry schedule set example --kind traffic-sync --source queue ${timing}`
    db.delete(schedules).run()
    stored('example', 'traffic-sync', cron, timezone, { recurrence, sourceId: 'archived' })
    expect((await read('example', [TRAFFIC]))[TRAFFIC], label).toMatchObject({
      status: 'fail',
      code: 'traffic.sync-schedule.other-source',
      summary: `No schedule syncs the traffic source "Example Queue", so its traffic stops at its last sync (${STORED_AT}). The traffic-sync schedule is set to source archived instead.`,
      remediation: `Point it at this source: \`${set}\`.`,
    })

    db.update(schedules).set({ sourceId: 'queue' }).run()
    expect((await read('example', [TRAFFIC]))[TRAFFIC]?.code, label).toBe(runs ? 'traffic.sync-schedule.ok' : 'traffic.sync-schedule.invalid')

    db.update(schedules).set({ enabled: false }).run()
    expect((await read('example', [TRAFFIC]))[TRAFFIC], label).toMatchObject({
      status: 'skipped',
      code: 'traffic.sync-schedule.disabled',
      remediation: resaves
        ? 'To turn it back on: `canonry schedule enable example --kind traffic-sync`.'
        : `To turn it back on, give it a new timing, because its stored one cannot be saved again: \`${set}\`.`,
    })
  }
})

it('warns about each connected integration only the combined refresh keeps current, until it can run', async () => {
  const refresh = async () => (await read('example', [REFRESH]))[REFRESH]
  const daily = 'canonry schedule set example --kind data-refresh --preset daily'
  const storeless = Fastify()
  storeless.register(apiRoutes, { db, skipAuth: true })
  const unstored = await storeless.inject({ method: 'GET', url: `/api/v1/projects/example/doctor?check=${REFRESH}` })
  await storeless.close()
  expect(unstored.json<{ checks: Check[] }>().checks).toMatchObject([{ status: 'skipped', code: 'data-refresh.schedule.store-unavailable' }])
  // A row of another kind whose calendar no longer parses must not break this check.
  stored('example', 'site-audit', '', 'UTC')
  db.$client.exec(`UPDATE schedules SET recurrence = '{' WHERE kind = 'site-audit'`)
  expect(await refresh()).toMatchObject({ status: 'skipped', code: 'data-refresh.schedule.not-connected' })
  connected.add('gsc')
  expect(await refresh()).toMatchObject({
    status: 'warn',
    code: 'data-refresh.schedule.missing',
    summary: 'No data-refresh schedule exists, so Search Console data stops at its last sync.',
    remediation: `Add one: \`${daily}\`.`,
    alert: { label: 'Data refresh not scheduled', line: 'No schedule refreshes Search Console, so its data stops at the last sync.', next: `Add one with \`${daily}\`.` },
  })

  // A job with its own schedule leaves the combined refresh. Bing has two jobs, and this gives one of them a schedule.
  connected.add('ga4').add('bing')
  for (const kind of ['ga-sync', 'bing-sync']) await putSchedule({ kind, preset: 'daily' })
  for (bingAccess of [bingKey, bingSignIn]) expect(await refresh()).toMatchObject({
    code: 'data-refresh.schedule.missing',
    alert: { line: 'No schedule refreshes Search Console and Bing index coverage, so their data stops at the last sync.' },
    details: { connected: ['gsc', 'ga4', 'bing'], jobs: ['gsc-sync', 'bing-inspect-sitemap'] },
  })
  for (const kind of ['gsc-sync', 'bing-inspect-sitemap']) await putSchedule({ kind, preset: 'daily' })
  expect(await refresh()).toMatchObject({
    status: 'skipped',
    code: 'data-refresh.schedule.own-schedules',
    summary: 'Search Console, GA4 and Bing have their own schedules, so they need no data-refresh schedule.',
  })

  // Pausing its own schedule turns a job off, or returns it to the combined refresh once there is one.
  await putSchedule({ kind: 'ga-sync', preset: 'daily', enabled: false })
  expect(await refresh()).toMatchObject({
    status: 'skipped',
    code: 'data-refresh.schedule.own-schedules',
    summary: 'Search Console, GA4 and Bing have their own schedules, so they need no data-refresh schedule. Turned off: ga-sync.',
    remediation: 'To turn it back on: `canonry schedule enable example --kind ga-sync`.',
  })
  // A combined refresh would restart that job, so the fix gives each job that has no schedule its own.
  db.delete(integrationSchedules).where(inArray(integrationSchedules.kind, ['gsc-sync', 'bing-sync'])).run()
  expect(await refresh()).toMatchObject({
    status: 'warn',
    code: 'data-refresh.schedule.missing',
    summary: 'No data-refresh schedule exists, so Search Console and Bing search data stops at its last sync.',
    remediation: 'Add one each: `canonry schedule set example --kind gsc-sync --preset daily` and `canonry schedule set example --kind bing-sync --preset daily`.',
  })
  for (const kind of ['gsc-sync', 'bing-sync']) await putSchedule({ kind, preset: 'daily' })
  await putSchedule({ kind: 'data-refresh', preset: 'daily' })
  expect(await refresh()).toMatchObject({ status: 'ok', code: 'data-refresh.schedule.ok', summary: 'The data-refresh schedule refreshes GA4 (0 6 * * *, UTC).' })
  await putSchedule({ kind: 'data-refresh', preset: 'daily', enabled: false })
  expect(await refresh()).toMatchObject({ status: 'skipped', code: 'data-refresh.schedule.disabled', remediation: 'To turn it back on: `canonry schedule enable example --kind data-refresh`.' })
  // As an older version could have stored it.
  const store = (row: Partial<typeof schedules.$inferInsert>) => db.update(schedules).set({ enabled: true, ...row }).where(eq(schedules.kind, 'data-refresh')).run()
  store({ timezone: 'Mars/Olympus_Mons' })
  expect(await refresh()).toMatchObject({ status: 'warn', code: 'data-refresh.schedule.invalid', remediation: `Set a timing that runs: \`${daily} --timezone=UTC\`.` })
  // `schedule set` keeps a paused refresh schedule paused, so this takes both commands.
  store({ enabled: false })
  expect(await refresh()).toMatchObject({
    status: 'skipped',
    code: 'data-refresh.schedule.disabled',
    remediation: `To turn it back on, first give it a new timing, because its stored one cannot be saved again: \`${daily} --timezone=UTC\`. Then: \`canonry schedule enable example --kind data-refresh\`.`,
  })
  store({ cronExpr: '', preset: null, timezone: 'UTC', recurrence: { everyDays: 1, startDate: '2026-11-01', time: '06:00' } })
  expect(await refresh()).toMatchObject({ status: 'ok', summary: 'The data-refresh schedule refreshes GA4 (every day at 06:00, UTC).' })
})

it('sets old integration data aside while the schedule that refreshes it is turned off', async () => {
  const monthAgo = new Date(Date.now() - 40 * 24 * 60 * 60_000).toISOString()
  const date = monthAgo.slice(0, 10)
  connected.add('ga4').add('gsc')
  db.insert(gaDailyTotals).values({ id: 'ga', projectId: 'example', date, syncedAt: monthAgo, createdAt: monthAgo }).run()
  db.insert(gscDailyTotals).values({ id: 'gsc', projectId: 'example', date, clicks: 1, impressions: 1, position: '1', createdAt: monthAgo }).run()
  db.insert(gbpLocations).values({ id: 'gbp', projectId: 'example', accountName: 'accounts/1', locationName: 'locations/1', displayName: 'Example', selected: true, syncedAt: monthAgo, createdAt: monthAgo, updatedAt: monthAgo }).run()
  db.insert(adsConnections).values({ id: 'ads', projectId: 'example', adAccountId: 'account', lastSyncedAt: monthAgo, createdAt: monthAgo, updatedAt: monthAgo }).run()
  marketing = {
    googleAds: { credentialsPresent: true, grantedScopes: [], selectedLoginCustomerId: null, selectedCustomerId: '1', latestSnapshotAt: monthAgo },
    gtm: { credentialsPresent: true, grantedScopes: [], selectedAccountId: '1', selectedContainerId: '1', selectedWorkspaceId: '1', latestSnapshotAt: monthAgo },
  }
  const data = {
    'ga.data.recent-data': { job: 'ga-sync', finding: 'ga.data.not-syncing', aside: 'ga.data.schedule-off', name: 'GA4' },
    'gsc.data.recent-data': { job: 'gsc-sync', finding: 'gsc.data.not-syncing', aside: 'gsc.data.schedule-off', name: 'Search Console' },
    'gbp.data.recent-sync': { job: 'gbp-sync', finding: 'gbp.data.stale', aside: 'gbp.data.schedule-off', name: 'Business Profile' },
    'ads.data.recent-sync': { job: 'ads-sync', finding: 'ads.data.stale', aside: 'ads.data.schedule-off', name: 'OpenAI ads' },
    'google-ads.data.recent-snapshot': { job: 'google-ads-sync', finding: 'google-ads.data.snapshot-stale', aside: 'google-ads.data.schedule-off', name: 'Google Ads' },
    'gtm.data.recent-snapshot': { job: 'gtm-sync', finding: 'gtm.data.snapshot-stale', aside: 'gtm.data.schedule-off', name: 'Tag Manager' },
  }
  type DataCheck = keyof typeof data
  const ids = Object.keys(data) as DataCheck[]
  /** Reads one pass: each check in `reporting` reports its finding, and every other one stands aside for the combined schedule or its job's own. */
  const expectPass = async (reporting: readonly DataCheck[], schedule: 'combined' | 'own' = 'combined') => {
    const checks = await read('example', ids)
    expect(Object.fromEntries(ids.map(id => [id, checks[id]!.code]))).toEqual(Object.fromEntries(ids.map(id => [id, reporting.includes(id) ? data[id].finding : data[id].aside])))
    for (const id of ids.filter(candidate => !reporting.includes(candidate))) {
      const off = schedule === 'own' ? data[id].job : 'data-refresh'
      expect(checks[id]).toMatchObject({
        status: 'skipped',
        summary: `The ${off} schedule is turned off, so ${data[id].name} data does not refresh on its own.`,
        remediation: `To turn it back on: \`canonry schedule enable example --kind ${off}\`.`,
        details: { scheduleOff: { kind: off, finding: { code: data[id].finding } } },
      })
    }
    return checks
  }

  expect((await expectPass(ids))['ga.data.recent-data']).toMatchObject({ status: 'warn', urgent: true })
  await putSchedule({ kind: 'data-refresh', preset: 'daily' })
  await expectPass(ids)
  await putSchedule({ kind: 'data-refresh', preset: 'daily', enabled: false })
  expect((await expectPass([]))['ga.data.recent-data']).not.toHaveProperty('urgent')
  // The same for a combined refresh whose calendar is not JSON. A job on its own schedule stays on it, whatever that one's calendar holds.
  db.$client.exec(`UPDATE schedules SET recurrence = '{'`)
  expect((await expectPass(ids))['ga.data.recent-data']).toMatchObject({ status: 'warn', urgent: true })
  db.$client.exec('UPDATE schedules SET recurrence = NULL')
  await putSchedule({ kind: 'ga-sync', preset: 'daily' })
  db.$client.exec(`UPDATE integration_schedules SET recurrence = '{'`)
  await expectPass(['ga.data.recent-data'])
  db.$client.exec('UPDATE integration_schedules SET recurrence = NULL')

  // Each job leaves the combined refresh for its own schedule while that is on, and goes back to it while that is off.
  for (const id of ids) {
    await putSchedule({ kind: data[id].job, preset: 'daily' })
    await expectPass([id])
    await putSchedule({ kind: data[id].job, preset: 'daily', enabled: false })
  }
  await expectPass([])
  await putSchedule({ kind: 'data-refresh', preset: 'daily', enabled: true })
  await expectPass(ids)
  // With no combined refresh to go back to, turning off its own schedule turned each job off. Nobody turned off one with no schedule at all.
  for (const kind of ['data-refresh', 'gsc-sync']) {
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/projects/example/schedule?kind=${kind}` })).statusCode).toBe(204)
  }
  await expectPass(['gsc.data.recent-data'], 'own')

  // A broken date is a bad row, not old data, so it is reported while the schedule is off.
  await putSchedule({ kind: 'data-refresh', preset: 'daily', enabled: false })
  await expectPass([])
  for (const table of [gaDailyTotals, gscDailyTotals]) db.update(table).set({ date: 'not-a-date' }).run()
  const tomorrow = new Date(Date.now() + 24 * 60 * 60_000).toISOString()
  for (const [googleAds, gtm, expected] of [
    ['not-a-date', tomorrow, ['google-ads.data.snapshot-timestamp-invalid', 'gtm.data.snapshot-in-future']],
    [tomorrow, 'not-a-date', ['google-ads.data.snapshot-in-future', 'gtm.data.snapshot-timestamp-invalid']],
  ] as const) {
    marketing.googleAds!.latestSnapshotAt = googleAds
    marketing.gtm!.latestSnapshotAt = gtm
    const checks = await read('example', ids)
    expect(ids.map(id => checks[id]!.code)).toEqual(['ga.data.unreadable-date', 'gsc.data.unreadable-date', 'gbp.data.schedule-off', 'ads.data.schedule-off', ...expected])
  }
})
