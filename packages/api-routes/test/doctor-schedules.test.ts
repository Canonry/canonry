import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, schedules, type DatabaseClient } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'

const STORED_AT = '2026-03-01T00:00:00.000Z'
/** Each row was edited after it was created, so a printed version names this one. */
const EDITED_AT = '2026-03-08T09:30:00.000Z'
const matchStep = 'Change a field so some time matches: the scheduler runs a cron only on days that match both its day of month and its day of week, and only at times that exist in its timezone.'
const formatStep = 'Separate its five fields with single spaces, and write each as `*`, a number, a range (`1-5`) or a list (`1,15`), with a step only after `*` or a range (`*/15`), on dates that exist.'
const timezoneStep = 'Use an IANA timezone name, such as `UTC` or `America/New_York`.'

let db: DatabaseClient
let app: FastifyInstance

beforeEach(async () => {
  db = createTestDatabase()
  for (const name of ['example', 'quiet']) {
    db.insert(projects).values({
      id: name, name, displayName: name, canonicalDomain: `${name}.test`,
      country: 'US', language: 'en', createdAt: STORED_AT, updatedAt: STORED_AT,
    }).run()
  }
  app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  await app.ready()
})

afterEach(async () => {
  await app.close()
  db.$client.close()
})

/** A schedule row as an older version saved it, before the writers refused crons the scheduler cannot run. */
function stored(projectId: string, kind: string, cronExpr: string, timezone: string, extra: { enabled?: boolean; recurrence?: { everyDays: number; startDate: string; time: string } } = {}) {
  db.insert(schedules).values({
    id: `${projectId}-${kind}`, projectId, kind, cronExpr, timezone, recurrence: extra.recurrence ?? null,
    enabled: extra.enabled ?? true, enabledAt: STORED_AT, providers: [], createdAt: STORED_AT, updatedAt: EDITED_AT,
  }).run()
}

async function grade(project: string) {
  const response = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/doctor?check=schedules.cron.runnable` })
  expect(response.statusCode, response.body).toBe(200)
  const [check] = response.json<{ checks: Array<Record<string, unknown>> }>().checks
  return check
}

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
    summary: 'All 3 enabled cron schedules can run.',
    details: { checked: 3 },
  }))
})

it('skips a project with no enabled cron schedule to grade', async () => {
  stored('quiet', 'answer-visibility', '0 0 1-7 * 1#5', 'UTC', { enabled: false })
  stored('quiet', 'seo-sync', '5/15 * * * *', 'UTC')
  expect(await grade('quiet')).toMatchObject({ status: 'skipped', code: 'schedules.cron.none' })
  // Control: the same project with one enabled cron is graded.
  const created = await app.inject({ method: 'PUT', url: '/api/v1/projects/quiet/schedule', payload: { kind: 'bing-sync', cron: '0 */6 * * *' } })
  expect(created.statusCode, created.body).toBe(201)
  expect(await grade('quiet')).toMatchObject({ status: 'ok', code: 'schedules.cron.ok', summary: 'The enabled cron schedule can run.' })
})
