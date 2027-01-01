import { eq, inArray } from 'drizzle-orm'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { CalendarRecurrence } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  adsConnections, auditLog, gaDailyTotals, gbpLocations, gscDailyTotals, integrationSchedules, projects, schedules, trafficSources, type DatabaseClient,
} from '@canonry/canonry-db'
import type { AdsCredentialStore } from '../src/ads.js'
import type { BingConnectionStore } from '../src/bing.js'
import type { GoogleMarketingDoctorInputResolver } from '../src/doctor/checks/google-marketing.js'
import { apiRoutes, type GoogleConnectionStore } from '../src/index.js'
import type { CloudflareTrafficCredentialStore } from '../src/traffic.js'
import type { SocialStatsCredentialStore } from '../src/social-stats.js'
import type { WebAnalyticsCredentialStore } from '../src/web-analytics.js'

const STORED_AT = '2026-03-01T00:00:00.000Z'
/** Each row was edited after it was created, so a printed version names this one. */
const EDITED_AT = '2026-03-08T09:30:00.000Z'
const matchStep = 'Change a field so some time matches: the scheduler runs a cron only on days that match both its day of month and its day of week, and only at times that exist in its timezone.'
const formatStep = 'Separate its five fields with single spaces, and write each as `*`, a number, a range (`1-5`) or a list (`1,15`), with a step only after `*` or a range (`*/15`), on dates that exist.'
const timezoneStep = 'Use an IANA timezone name, such as `UTC` or `America/New_York`.'
const calendarStep = 'It takes only a whole number of days from 1 to 3650, a start date (`2026-01-31`) and a time (`06:00`).'

let db: DatabaseClient
let app: FastifyInstance
/** The integrations connected for `example`. */
let connected: Set<'gsc' | 'ga4' | 'bing' | 'gbp' | 'ads' | 'google-ads' | 'gtm' | 'web-analytics' | 'social-stats'>
/** The two things a sync needs of a source. OpenAI ads: the account row and its key. Tag Manager: an account and a container. The others need one. */
let has: { first: boolean; second: boolean }
/** When Google Ads and Tag Manager last stored a snapshot. */
let snapshotAt: { googleAds: string; gtm: string }
/** Bing connects with an API key or with a sign-in. */
const bingKey = { apiKey: 'test-bing-key' }
const bingSignIn = { oauth: { grantId: 'grant', accountKey: 'account', accessToken: 'access', refreshToken: 'refresh', tokenExpiresAt: STORED_AT } }
let bingAccess: typeof bingKey | typeof bingSignIn

const googleConnectionStore: GoogleConnectionStore = {
  listConnections: () => [],
  getConnection: (domain, connectionType) => (domain === 'example.test' && connected.has(connectionType)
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

const adsCredentialStore: AdsCredentialStore = {
  getConnection: projectName => (projectName === 'example' && connected.has('ads') && has.second
    ? { projectName, apiKey: 'test-ads-key', createdAt: STORED_AT, updatedAt: STORED_AT }
    : undefined),
  upsertConnection: entry => entry,
  removeConnection: () => false,
}
const getGoogleMarketingDoctorInput: GoogleMarketingDoctorInputResolver = ({ project }) => {
  const grant = { credentialsPresent: true, grantedScopes: [] }
  const pick = (made: boolean) => (made ? '1234567890' : null)
  return {
    googleAds: project?.name === 'example' && connected.has('google-ads') ? { ...grant, latestSnapshotAt: snapshotAt.googleAds, selectedLoginCustomerId: '9876543210', selectedCustomerId: pick(has.first && has.second) } : null,
    gtm: project?.name === 'example' && connected.has('gtm') ? { ...grant, latestSnapshotAt: snapshotAt.gtm, selectedAccountId: pick(has.first), selectedContainerId: pick(has.second), selectedWorkspaceId: null } : null,
  }
}
const socialStatsCredentialStore: SocialStatsCredentialStore = {
  list: () => [],
  hasConnection: projectId => projectId === 'example' && connected.has('social-stats') && has.first && has.second,
  upsert: () => undefined,
  delete: () => false,
}
const webAnalyticsCredentialStore: WebAnalyticsCredentialStore = {
  // As the server's store answers once config.yaml is edited under it: only what it already knew is left.
  get: () => { throw new Error('The web analytics connection changed.') },
  list: () => { throw new Error('The web analytics connection changed.') },
  hasConnection: projectId => projectId === 'example' && connected.has('web-analytics') && has.first && has.second,
  upsert: () => undefined,
  delete: () => false,
}

beforeEach(async () => {
  db = createTestDatabase()
  for (const name of ['example', 'quiet']) {
    db.insert(projects).values({
      id: name, name, displayName: name, canonicalDomain: `${name}.test`,
      country: 'US', language: 'en', createdAt: STORED_AT, updatedAt: STORED_AT,
    }).run()
  }
  // Rows a connection leaves in the database. Neither counts until its store also has the connection.
  db.insert(gbpLocations).values({ id: 'location', projectId: 'example', accountName: 'accounts/1', locationName: 'locations/1', displayName: 'Example', selected: true, createdAt: STORED_AT, updatedAt: STORED_AT }).run()
  db.insert(adsConnections).values({ id: 'account', projectId: 'example', adAccountId: 'account', createdAt: STORED_AT, updatedAt: STORED_AT }).run()
  connected = new Set()
  has = { first: true, second: true }
  snapshotAt = { googleAds: STORED_AT, gtm: STORED_AT }
  bingAccess = bingKey
  app = Fastify()
  app.register(apiRoutes, {
    db, skipAuth: true, googleConnectionStore, bingConnectionStore, cloudflareTrafficCredentialStore, adsCredentialStore, getGoogleMarketingDoctorInput, webAnalyticsCredentialStore, socialStatsCredentialStore,
  })
  await app.ready()
})

afterEach(async () => {
  await app.close()
  db.$client.close()
})

/** A schedule row as an older version saved it, before the writers refused timings the scheduler cannot run. */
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
  const weekly = { everyDays: 7, startDate: '2026-03-02', time: '06:00' }
  stored('example', 'answer-visibility', '0 0 1-7 * 1#5', 'UTC')
  stored('example', 'gbp-sync', '5/15 * * * *', 'UTC')
  stored('example', 'data-refresh', '30 12 * * *', 'UTC')
  stored('example', 'ads-sync', '', 'UTC', { recurrence: weekly })
  // Graded elsewhere or not due to run: the SEO refresh check grades its own
  // schedule, and a paused one never runs.
  stored('example', 'seo-sync', '0 0 1-7 * 1#5', 'UTC')
  stored('example', 'site-audit', '', 'Mars/Olympus_Mons', { enabled: false, recurrence: weekly })
  // Nor may a paused calendar that no longer parses hide the ones that are on.
  db.$client.exec(`UPDATE schedules SET recurrence = '{' WHERE kind = 'site-audit'`)

  // In zones the scheduler knows, each can be paused, so nothing offers a remove or names a zone.
  const crons = `answer-visibility: Set it again, for example with \`canonry schedule set example --kind answer-visibility --preset weekly --expected-updated-at ${EDITED_AT}\`, or pause it with \`canonry schedule disable example --kind answer-visibility\`.`
  const gbp = `gbp-sync: Set it again, for example with \`canonry schedule set example --kind gbp-sync --preset daily --expected-updated-at ${EDITED_AT}\`, or pause it with \`canonry schedule disable example --kind gbp-sync\`.`
  const intro = "Each schedule's reason is in details, which the doctor prints with `--format json`."
  expect((await grade('example'))!.remediation).toBe(`${intro} ${crons} ${gbp}`)

  // The scheduler registers a calendar in a zone it does not know, and never fires it.
  stored('example', 'backlinks-sync', '0 3 * * *', 'Mars/Olympus_Mons')
  stored('example', 'doctor', '', 'Not/AZone', { recurrence: weekly })
  // Only the zone is wrong in these two, so each keeps its own timing.
  const backlinks = `backlinks-sync: Set it again with \`canonry schedule set example --kind backlinks-sync --cron '0 3 * * *' --timezone=UTC --expected-updated-at ${EDITED_AT}\`, or remove it with \`canonry schedule remove example --kind backlinks-sync --expected-updated-at ${EDITED_AT}\`.`
  const calendarFix = `Set it again with \`canonry schedule set example --kind doctor --every-days 7 --start-date 2026-03-02 --at 06:00 --timezone=UTC --expected-updated-at ${EDITED_AT}\`, or remove it with \`canonry schedule remove example --kind doctor --expected-updated-at ${EDITED_AT}\`.`
  expect(await grade('example')).toMatchObject({
    status: 'warn',
    code: 'schedules.cron.unrunnable',
    summary: 'The scheduler cannot run 4 enabled schedules, so they never start: answer-visibility, backlinks-sync, doctor, gbp-sync.',
    remediation: `${intro} ${crons} ${backlinks} doctor: ${calendarFix} ${gbp}`,
    details: {
      checked: 6,
      schedules: [
        { kind: 'answer-visibility', cron: '0 0 1-7 * 1#5', timezone: 'UTC', reason: 'cron-never-runs', message: `Cron \`0 0 1-7 * 1#5\` never runs in UTC: no time matches all of its fields. ${matchStep}` },
        { kind: 'backlinks-sync', cron: '0 3 * * *', timezone: 'Mars/Olympus_Mons', reason: 'timezone-unknown', message: `The scheduler does not know the timezone \`Mars/Olympus_Mons\` of cron \`0 3 * * *\`. ${timezoneStep}` },
        { kind: 'doctor', recurrence: weekly, timezone: 'Not/AZone', reason: 'timezone-unknown', message: `The scheduler does not know the timezone \`Not/AZone\`. ${timezoneStep}` },
        { kind: 'gbp-sync', cron: '5/15 * * * *', recurrence: null, timezone: 'UTC', reason: 'cron-unreadable', message: `The scheduler cannot read the minute field \`5/15\` in cron \`5/15 * * * *\`. ${formatStep}` },
      ],
    },
    alert: {
      label: 'Schedule never runs',
      line: 'The scheduler cannot run 4 schedules, so they never start.',
      // Chat receivers cut a long field, so several fixes stay in the doctor.
      next: "Run `canonry doctor --project example --check schedules.cron.runnable` for each one's fix.",
    },
  })

  // The two fixes it names, as the CLI sends them: `schedule set` with a timing
  // the scheduler runs, and `schedule disable`, which resends the stored one.
  await putSchedule({ kind: 'answer-visibility', cron: '0 0 1-7 * 1', timezone: 'UTC' })
  await putSchedule({ kind: 'gbp-sync', cron: '5/15 * * * *', timezone: 'UTC', enabled: false, expectedUpdatedAt: EDITED_AT })
  await putSchedule({ kind: 'backlinks-sync', cron: '0 3 * * *', timezone: 'UTC' })
  expect(await grade('example')).toMatchObject({
    status: 'warn',
    code: 'schedules.cron.unrunnable',
    summary: 'The scheduler cannot run the doctor schedule (every 7 days at 06:00 in Not/AZone), so it never starts.',
    remediation: `The scheduler does not know the timezone \`Not/AZone\`. ${timezoneStep} ${calendarFix}`,
    details: { checked: 5, schedules: [{ kind: 'doctor', updatedAt: EDITED_AT }] },
    alert: { line: 'The scheduler cannot run the doctor schedule, so it never starts.', next: `Set it again with \`canonry schedule set example --kind doctor --every-days 7 --start-date 2026-03-02 --at 06:00 --timezone=UTC --expected-updated-at ${EDITED_AT}\`.` },
  })
  // No pause is offered for it, because pausing resends the stored zone, which the route refuses.
  const pause = (timing: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/v1/projects/example/schedule', payload: { kind: 'doctor', ...timing, enabled: false, expectedUpdatedAt: EDITED_AT } })
  expect((await pause({ recurrence: weekly, timezone: 'Not/AZone' })).json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: 'Invalid timezone: Not/AZone' } })

  // Nor for a calendar another version saved with a field this one refuses, in a zone it knows.
  const unread = { ...weekly, weekday: 1 }
  db.update(schedules).set({ recurrence: unread, timezone: 'UTC' }).where(eq(schedules.kind, 'doctor')).run()
  expect(await grade('example')).toMatchObject({
    summary: 'The scheduler cannot run the doctor schedule (a calendar it cannot read), so it never starts.',
    remediation: `The scheduler cannot read the stored calendar. ${calendarStep} Set it again, for example with \`canonry schedule set example --kind doctor --preset daily --expected-updated-at ${EDITED_AT}\`, or remove it with \`canonry schedule remove example --kind doctor --expected-updated-at ${EDITED_AT}\`.`,
    details: { schedules: [{ kind: 'doctor', recurrence: unread, reason: 'calendar-unreadable' }] },
  })
  expect((await pause({ recurrence: unread, timezone: 'UTC' })).json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: 'Invalid schedule payload' } })
  expect((await removeSchedule('doctor')).statusCode).toBe(204)

  // A remove printed above, run late from an old alert, keeps the repaired row.
  const late = await removeSchedule('backlinks-sync')
  expect(late.statusCode).toBe(409)
  expect(late.json()).toMatchObject({ error: { code: 'SCHEDULE_VERSION_CONFLICT' } })
  expect(await grade('example')).toEqual(expect.objectContaining({
    status: 'ok',
    code: 'schedules.cron.ok',
    // The SEO check still grades the seo-sync row stored at the start, so the pass names it.
    summary: 'All 4 enabled schedules checked here can run. The seo-sync schedule has its own check, seo.data.recent-refresh.',
    details: { checked: 4, gradedElsewhere: [{ kind: 'seo-sync', check: 'seo.data.recent-refresh' }] },
  }))
})

it('skips a project with no enabled schedule to grade', async () => {
  stored('quiet', 'answer-visibility', '0 0 1-7 * 1#5', 'UTC', { enabled: false })
  expect(await grade('quiet')).toMatchObject({ status: 'skipped', code: 'schedules.cron.none', summary: 'No enabled schedule to check.' })
  // The SEO check grades an enabled seo-sync row.
  stored('quiet', 'seo-sync', '5/15 * * * *', 'UTC')
  expect(await grade('quiet')).toMatchObject({
    status: 'skipped',
    code: 'schedules.cron.none',
    summary: 'No enabled schedule to check here. The seo-sync schedule has its own check, seo.data.recent-refresh.',
  })
  // Control: the same project with one enabled schedule is graded.
  const created = await app.inject({ method: 'PUT', url: '/api/v1/projects/quiet/schedule', payload: { kind: 'bing-sync', cron: '0 */6 * * *' } })
  expect(created.statusCode, created.body).toBe(201)
  expect(await grade('quiet')).toMatchObject({
    status: 'ok',
    code: 'schedules.cron.ok',
    summary: 'The enabled schedule checked here can run. The seo-sync schedule has its own check, seo.data.recent-refresh.',
  })
})

it('reports an unrunnable sync schedule once, by its own check while something needs it', async () => {
  const codes = async () => {
    const checks = await read('example', ['schedules.cron.runnable', TRAFFIC, REFRESH])
    const cron = checks['schedules.cron.runnable']!.details as { schedules?: Array<{ kind: string }> } | undefined
    return { cron: cron?.schedules?.map(row => row.kind) ?? [], traffic: checks[TRAFFIC]!.code, refresh: checks[REFRESH]!.code }
  }
  const calendar = { recurrence: { everyDays: 1, startDate: '2026-03-02', time: '06:00' }, timezone: 'Mars/Olympus_Mons' }
  stored('example', 'traffic-sync', '5/15 * * * *', 'UTC', { sourceId: 'queue' })
  stored('example', 'data-refresh', '', calendar.timezone, { recurrence: calendar.recurrence })
  // Nothing is connected for either to sync, so only the general check reports them.
  expect(await codes()).toEqual({ cron: ['data-refresh', 'traffic-sync'], traffic: 'traffic.sync-schedule.no-source', refresh: 'data-refresh.schedule.not-connected' })
  // Nothing needs them, so the one fix for each is a remove. The route refuses to set or pause a traffic-sync schedule whose source is gone.
  const remove = (kind: string) => `remove it with \`canonry schedule remove example --kind ${kind} --expected-updated-at ${EDITED_AT}\`.`
  expect((await grade('example'))!.remediation).toBe("Each schedule's reason is in details, which the doctor prints with `--format json`. "
    + `data-refresh: No connected source needs it, so ${remove('data-refresh')} traffic-sync: No traffic source needs it, so ${remove('traffic-sync')}`)
  const paused = { kind: 'traffic-sync', cron: '5/15 * * * *', sourceId: 'queue', enabled: false }
  expect((await app.inject({ method: 'PUT', url: '/api/v1/projects/example/schedule', payload: paused })).json()).toMatchObject({ error: { code: 'NOT_FOUND' } })

  connectQueue('queue', STORED_AT)
  connected.add('gsc')
  expect(await codes()).toEqual({ cron: [], traffic: 'traffic.sync-schedule.invalid', refresh: 'data-refresh.schedule.invalid' })
  expect((await grade('example'))?.summary).toBe('No enabled schedule to check here. The data-refresh and traffic-sync schedules have their own checks: data-refresh.schedule and traffic.source.sync-schedule.')

  // Search Console leaves the combined refresh for its own schedule, so nothing needs the combined one. Neither can run.
  await putSchedule({ kind: 'gsc-sync', cron: '0 6 * * *' })
  db.update(integrationSchedules).set({ cronExpr: '', ...calendar }).run()
  expect(await codes()).toEqual({ cron: ['data-refresh', 'gsc-sync'], traffic: 'traffic.sync-schedule.invalid', refresh: 'data-refresh.schedule.own-schedules' })

  // Control: while its source exists, the route takes the pause it refused above.
  await putSchedule(paused)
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
    summary: 'No data-refresh schedule is needed: Search Console, GA4 and Bing have their own schedules.',
  })

  // Pausing its own schedule turns a job off, or returns it to the combined refresh once there is one.
  await putSchedule({ kind: 'ga-sync', preset: 'daily', enabled: false })
  expect(await refresh()).toMatchObject({
    status: 'skipped',
    code: 'data-refresh.schedule.own-schedules',
    summary: 'No data-refresh schedule is needed: Search Console, GA4 and Bing have their own schedules. Turned off: ga-sync.',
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
  // Once the combined one is off too, that job is off for good, and its own schedule is what turns it back on.
  await putSchedule({ kind: 'data-refresh', preset: 'daily', enabled: false })
  expect(await refresh()).toMatchObject({ status: 'skipped', code: 'data-refresh.schedule.own-schedules', remediation: 'To turn it back on: `canonry schedule enable example --kind ga-sync`.' })
  db.delete(integrationSchedules).where(eq(integrationSchedules.kind, 'ga-sync')).run()
  expect(await refresh()).toMatchObject({ status: 'skipped', code: 'data-refresh.schedule.disabled', remediation: 'To turn it back on: `canonry schedule enable example --kind data-refresh`.' })
  // As an older version could have stored it.
  const store = (row: Partial<typeof schedules.$inferInsert>) => db.update(schedules).set({ enabled: true, updatedAt: EDITED_AT, ...row }).where(eq(schedules.kind, 'data-refresh')).run()
  store({ timezone: 'Mars/Olympus_Mons' })
  expect(await refresh()).toMatchObject({ status: 'warn', code: 'data-refresh.schedule.invalid', remediation: `Set a timing that runs: \`${daily} --timezone=UTC --expected-updated-at ${EDITED_AT}\`.` })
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

it('asks for a schedule for every other source a data refresh covers, unless somebody turned its job off', async () => {
  const refresh = async () => (await read('example', [REFRESH]))[REFRESH]
  const daily = 'canonry schedule set example --kind data-refresh --preset daily'
  const sources = [
    ['gbp', 'gbp-sync', 'Business Profile'],
    ['ads', 'ads-sync', 'OpenAI ads'],
    ['google-ads', 'google-ads-sync', 'Google Ads'],
    ['gtm', 'gtm-sync', 'Tag Manager'],
    ['web-analytics', 'web-analytics-sync', 'web analytics'],
    ['social-stats', 'social-stats-sync', 'social stats'],
  ] as const
  const give = (first: boolean, second: boolean) => {
    has = { first, second }
    db.update(gbpLocations).set({ selected: first && second }).run()
    db.update(adsConnections).set({ projectId: first ? 'example' : 'quiet' }).run()
  }
  const alone = 'Add one: `canonry schedule set example --kind gsc-sync --preset daily`.'
  for (const [source, kind, name] of sources) {
    connected = new Set([source])
    // Without either half every sync would be refused.
    for (const [first, second] of [[false, true], [true, false]] as const) {
      give(first, second)
      expect(await refresh(), source).toMatchObject({ status: 'skipped', code: 'data-refresh.schedule.not-connected' })
    }
    give(true, true)
    expect(await refresh(), source).toMatchObject({
      status: 'warn',
      code: 'data-refresh.schedule.missing',
      remediation: `Add one: \`${daily}\`.`,
      details: { connected: [source], jobs: [kind] },
      alert: { line: `No schedule refreshes ${name}, so its data stops at the last sync.`, next: `Add one with \`${daily}\`.` },
    })

    // Turned off is somebody's choice, so it is shown without an alert.
    await putSchedule({ kind, preset: 'daily', enabled: false })
    const off = await refresh()
    expect(off, source).toMatchObject({
      status: 'skipped',
      code: 'data-refresh.schedule.own-schedules',
      summary: `No data-refresh schedule is needed: ${name} has its own schedule. Turned off: ${kind}.`,
      remediation: `To turn it back on: \`canonry schedule enable example --kind ${kind}\`.`,
      // So an alert it had opened closes without being called fixed.
      details: { scheduleOff: { kind } },
    })
    expect(off!.alert, source).toBeUndefined()
    // Nor does a combined refresh that never runs bring the job up, and repairing that one would run the job again.
    stored('example', 'data-refresh', '5/15 * * * *', 'UTC')
    expect(await refresh(), source).toEqual({ ...off, durationMs: expect.any(Number) })
    const remove = `canonry schedule remove example --kind data-refresh --expected-updated-at ${EDITED_AT}`
    // Removing it leaves the paused job with only its own schedule, so the fix says how to turn that back on.
    const fix = `The ${kind} schedule is turned off, so ${name} data does not refresh on its own. To turn it back on: \`canonry schedule enable example --kind ${kind}\`. Either way, remove the data-refresh schedule, which no other source needs, with \`${remove}\`.`
    expect(await grade('example'), source).toMatchObject({ remediation: fix, alert: { next: fix } })

    // A combined refresh would run that job again, even one whose source is disconnected for now. So no fix sets, repairs or enables one.
    connected = new Set(['gsc'])
    expect(await refresh(), source).toMatchObject({
      status: 'warn',
      code: 'data-refresh.schedule.invalid',
      remediation: `Repairing it would also run a job that is turned off, so give Search Console its own schedule and remove it: \`canonry schedule set example --kind gsc-sync --preset daily\` and \`${remove}\`.`,
    })
    db.update(schedules).set({ enabled: false }).where(eq(schedules.kind, 'data-refresh')).run()
    expect(await refresh(), source).toMatchObject({
      status: 'skipped',
      code: 'data-refresh.schedule.disabled',
      remediation: 'To refresh Search Console without the jobs that are turned off: `canonry schedule set example --kind gsc-sync --preset daily`.',
    })
    db.delete(schedules).where(eq(schedules.kind, 'data-refresh')).run()
    expect(await refresh(), source).toMatchObject({ status: 'warn', code: 'data-refresh.schedule.missing', remediation: alone })
    for (const table of [schedules, integrationSchedules]) db.delete(table).run()
  }

  connected = new Set(sources.map(([source]) => source))
  // With one job off, each of these needs a command of its own. Chat receivers would cut that many.
  await putSchedule({ kind: 'gsc-sync', preset: 'daily', enabled: false })
  expect(await refresh()).toMatchObject({
    code: 'data-refresh.schedule.missing',
    remediation: expect.stringMatching(/^Add one each: (`canonry schedule set example --kind [a-z-]+-sync --preset daily`(, | and |\.$)){6}$/),
    alert: { next: 'Run `canonry doctor --project example --check data-refresh.schedule` for the 6 commands that fix it.' },
  })
  await putSchedule({ kind: 'data-refresh', preset: 'daily' })
  expect(await refresh()).toMatchObject({
    status: 'ok',
    summary: 'The data-refresh schedule refreshes Business Profile, OpenAI ads, Google Ads, Tag Manager, web analytics and social stats (0 6 * * *, UTC).',
  })
})

it('sets old integration data aside while the schedule that refreshes it is turned off', async () => {
  const monthAgo = new Date(Date.now() - 40 * 24 * 60 * 60_000).toISOString()
  const date = monthAgo.slice(0, 10)
  connected = new Set(['ga4', 'gsc', 'google-ads', 'gtm'])
  snapshotAt = { googleAds: monthAgo, gtm: monthAgo }
  db.insert(gaDailyTotals).values({ id: 'ga', projectId: 'example', date, syncedAt: monthAgo, createdAt: monthAgo }).run()
  db.insert(gscDailyTotals).values({ id: 'gsc', projectId: 'example', date, clicks: 1, impressions: 1, position: '1', createdAt: monthAgo }).run()
  db.update(gbpLocations).set({ syncedAt: monthAgo }).run()
  db.update(adsConnections).set({ lastSyncedAt: monthAgo }).run()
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
  /**
   * Reads one pass. Each check in `reporting` reports its finding. Every other
   * one stands aside: for its job's own schedule when that is what is off
   * (`own`), and otherwise for the combined one.
   */
  const expectPass = async (reporting: readonly DataCheck[], own: readonly DataCheck[] = []) => {
    const checks = await read('example', ids)
    expect(Object.fromEntries(ids.map(id => [id, checks[id]!.code]))).toEqual(Object.fromEntries(ids.map(id => [id, reporting.includes(id) ? data[id].finding : data[id].aside])))
    for (const id of ids.filter(candidate => !reporting.includes(candidate))) {
      const { job, finding, name } = data[id]
      const off = own.includes(id) ? job : 'data-refresh'
      expect(checks[id]).toMatchObject({
        status: 'skipped',
        summary: `The ${off} schedule is turned off, so ${name} data does not refresh on its own.`,
        // Turning the combined one on would also run each job somebody turned off.
        remediation: off === job || own.length === 0
          ? `To turn it back on: \`canonry schedule enable example --kind ${off}\`.`
          : `To refresh ${name} without the jobs that are turned off: \`canonry schedule set example --kind ${job} --preset daily\`.`,
        details: { scheduleOff: { kind: off, finding: { code: finding } } },
      })
    }
    return checks
  }

  const setSchedule = (kind: string) => `or set a ${kind} schedule: \`canonry schedule set example --kind ${kind} --preset daily\`.`
  expect((await expectPass(ids))['ga.data.recent-data']).toMatchObject({ status: 'warn', urgent: true, remediation: expect.stringContaining(setSchedule('data-refresh')) })
  await putSchedule({ kind: 'data-refresh', preset: 'daily' })
  // A stored schedule set again would lose its timing or stay paused, so the fix offers one only while neither is stored.
  const syncOnly = 'Run `canonry ga sync example`.'
  expect((await expectPass(ids))['ga.data.recent-data']!.remediation).toBe(syncOnly)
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

  // Each job leaves the combined refresh for its own schedule while that is on. Turned off, it has none to go back to while that one is off too.
  for (const [index, id] of ids.entries()) {
    await putSchedule({ kind: data[id].job, preset: 'daily' })
    await expectPass([id], ids.slice(0, index))
    await putSchedule({ kind: data[id].job, preset: 'daily', enabled: false })
  }
  await expectPass([], ids)
  // A combined refresh that is on takes them back. One that cannot run is a fault, not somebody's choice, so the old data is reported.
  await putSchedule({ kind: 'data-refresh', preset: 'daily', enabled: true })
  await expectPass(ids)
  db.update(schedules).set({ timezone: 'Mars/Olympus_Mons' }).where(eq(schedules.kind, 'data-refresh')).run()
  const broken = await expectPass(ids)
  expect(broken['ga.data.recent-data']).toMatchObject({ status: 'warn', urgent: true, remediation: syncOnly })
  // Turning four connected sources back on takes too many commands for an alert.
  expect(await grade('example')).toMatchObject({
    remediation: expect.stringMatching(/ To turn them back on: (`canonry schedule enable example --kind [a-z-]+-sync`(, | and |\. )){4}Either way, remove the data-refresh schedule, /),
    alert: { next: 'Run `canonry doctor --project example --check schedules.cron.runnable` for the commands that fix it.' },
  })
  db.$client.exec(`UPDATE schedules SET recurrence = '{' WHERE kind = 'data-refresh'`)
  await expectPass(ids)
  db.$client.exec(`UPDATE schedules SET recurrence = NULL WHERE kind = 'data-refresh'`)
  // With no combined refresh to go back to, turning off its own schedule turned each job off. Nobody turned off one with no schedule at all.
  for (const kind of ['data-refresh', 'gsc-sync']) {
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/projects/example/schedule?kind=${kind}` })).statusCode).toBe(204)
  }
  // A combined refresh would run those again, so the fix is that one's own schedule.
  expect((await expectPass(['gsc.data.recent-data'], ids))['gsc.data.recent-data']!.remediation).toContain(setSchedule('gsc-sync'))
  await putSchedule({ kind: 'ga-sync', preset: 'daily', enabled: true })
  expect((await expectPass(['ga.data.recent-data', 'gsc.data.recent-data'], ids))['ga.data.recent-data']!.remediation).toBe(syncOnly)
  await putSchedule({ kind: 'ga-sync', preset: 'daily', enabled: false })

  // A broken date is a bad row, not old data, so it is reported while the schedule is off.
  await putSchedule({ kind: 'data-refresh', preset: 'daily', enabled: false })
  await expectPass([], ids.filter(id => id !== 'gsc.data.recent-data'))
  for (const table of [gaDailyTotals, gscDailyTotals]) db.update(table).set({ date: 'not-a-date' }).run()
  const tomorrow = new Date(Date.now() + 24 * 60 * 60_000).toISOString()
  for (const [googleAds, gtm, expected] of [
    ['not-a-date', tomorrow, ['google-ads.data.snapshot-timestamp-invalid', 'gtm.data.snapshot-in-future']],
    [tomorrow, 'not-a-date', ['google-ads.data.snapshot-in-future', 'gtm.data.snapshot-timestamp-invalid']],
  ] as const) {
    snapshotAt = { googleAds, gtm }
    const checks = await read('example', ids)
    expect(ids.map(id => checks[id]!.code)).toEqual(['ga.data.unreadable-date', 'gsc.data.unreadable-date', 'gbp.data.schedule-off', 'ads.data.schedule-off', ...expected])
  }
})
