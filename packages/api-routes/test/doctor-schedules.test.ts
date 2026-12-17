import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createClient, migrate, projects, schedules, type DatabaseClient } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'

const STORED_AT = '2026-03-01T00:00:00.000Z'
const matchStep = 'Change a field so some time matches: the scheduler runs a cron only on days that match both its day of month and its day of week, and only at times that exist in its timezone.'
const formatStep = 'Separate its five fields with single spaces, and write each as `*`, a number, a range (`1-5`) or a list (`1,15`), with a step only after `*` or a range (`*/15`), on dates that exist.'
const timezoneStep = 'Use an IANA timezone name, such as `UTC` or `America/New_York`.'

let directory: string
let db: DatabaseClient
let app: FastifyInstance

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-doctor-schedules-'))
  db = createClient(path.join(directory, 'test.db'))
  migrate(db)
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
  fs.rmSync(directory, { recursive: true, force: true })
})

/** A schedule row as an older version saved it, before the writers refused crons the scheduler cannot run. */
function stored(projectId: string, kind: string, cronExpr: string, timezone: string, extra: { enabled?: boolean; recurrence?: { everyDays: number; startDate: string; time: string } } = {}) {
  db.insert(schedules).values({
    id: `${projectId}-${kind}`, projectId, kind, cronExpr, timezone, recurrence: extra.recurrence ?? null,
    enabled: extra.enabled ?? true, enabledAt: STORED_AT, providers: [], createdAt: STORED_AT, updatedAt: STORED_AT,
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

// `schedule disable` resends the stored zone, which the route refuses when the
// scheduler does not know it, so with every row in such a zone the check
// offers no pause at all.
it('offers only remove, never pause, when every schedule it reports is in an unknown timezone', async () => {
  stored('example', 'gbp-sync', '0 6 * * *', 'Mars/Olympus_Mons')
  stored('example', 'backlinks-sync', '0 3 * * *', 'Not/AZone')
  const check = await grade('example')
  expect(check).toMatchObject({ status: 'warn', code: 'schedules.cron.unrunnable' })
  expect(check!.remediation).toContain('remove each with `canonry schedule remove example --kind <kind> --expected-updated-at <updatedAt>`')
  expect(check!.remediation).not.toContain('schedule disable')
})

it('warns about each stored schedule the scheduler cannot run until its named fix is applied', async () => {
  stored('example', 'answer-visibility', '0 0 1-7 * 1#5', 'UTC')
  stored('example', 'gbp-sync', '5/15 * * * *', 'UTC')
  stored('example', 'backlinks-sync', '0 3 * * *', 'Mars/Olympus_Mons')
  stored('example', 'data-refresh', '30 12 * * *', 'UTC')
  // Graded elsewhere or not due to run: the SEO refresh check grades its own
  // cron, a paused schedule never runs, and a calendar row has no cron.
  stored('example', 'seo-sync', '0 0 1-7 * 1#5', 'UTC')
  stored('example', 'site-audit', '0 6 31 2 *', 'UTC', { enabled: false })
  stored('example', 'ads-sync', '', 'UTC', { recurrence: { everyDays: 7, startDate: '2026-03-02', time: '06:00' } })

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
  await putSchedule({ kind: 'gbp-sync', cron: '5/15 * * * *', timezone: 'UTC', enabled: false, expectedUpdatedAt: STORED_AT })
  expect(await grade('example')).toMatchObject({
    status: 'warn',
    code: 'schedules.cron.unrunnable',
    summary: 'The scheduler cannot run the backlinks-sync schedule (cron `0 3 * * *` in Mars/Olympus_Mons), so it never starts.',
    remediation: `The scheduler does not know the timezone \`Mars/Olympus_Mons\` of cron \`0 3 * * *\`. ${timezoneStep} Then set it again with \`canonry schedule set example --kind backlinks-sync --cron <expr> --timezone <tz>\`, or remove it with \`canonry schedule remove example --kind backlinks-sync --expected-updated-at ${STORED_AT}\`.`,
    details: { checked: 3, schedules: [{ kind: 'backlinks-sync', reason: 'timezone-unknown', updatedAt: STORED_AT }] },
    alert: { line: 'The scheduler cannot run the backlinks-sync schedule, so it never starts.', next: 'Set it again with `canonry schedule set example --kind backlinks-sync --cron <expr> --timezone <tz>`.' },
  })

  await putSchedule({ kind: 'backlinks-sync', cron: '0 3 * * *', timezone: 'UTC' })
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
  stored('quiet', 'doctor', '0 */6 * * *', 'UTC')
  expect(await grade('quiet')).toMatchObject({ status: 'ok', code: 'schedules.cron.ok', summary: 'The enabled cron schedule can run.' })
})
