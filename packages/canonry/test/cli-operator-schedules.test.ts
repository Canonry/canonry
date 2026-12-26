import { describe, it, beforeAll, afterAll, expect, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { SchedulableRunKinds, isIndependentRefreshKind, isScheduleEnabled, refreshKinds, type CalendarRecurrence, type SchedulableRunKind } from '@canonry/canonry-contracts'
import { type DatabaseClient, allSchedules, integrationSchedules, schedules, scheduleTableForKind, trafficSources } from '@canonry/canonry-db'
import { startServer } from './helpers/cli-server.js'
import type { ApiClient } from '../src/client.js'
import { invokeCli, parseJsonOutput } from './cli-test-utils.js'

beforeAll(() => { vi.stubEnv('CI', '1') })
afterAll(() => { vi.unstubAllEnvs() })

function seedProject(client: ApiClient) {
  return client.putProject('test-proj', {
    displayName: 'Test', canonicalDomain: 'example.com', country: 'US', language: 'en',
  })
}

describe('operator CLI schedule changes', () => {
  let client: ApiClient
  let db: DatabaseClient
  const at = '2026-11-22T15:00:00.000Z'

  startServer(async context => {
    client = context.client
    db = context.db
    await seedProject(client)
  }, {
    providers: {}, isolated: true,
    ga4: { connections: [{ projectName: 'acme site', propertyId: '123456789', clientEmail: 'canonry@acme.example', privateKey: 'test-key', createdAt: at, updatedAt: at }] },
  })

  it('supports JSON output for schedule commands', async () => {
    const setResult = await invokeCli([
      'schedule',
      'set',
      'test-proj',
      '--preset',
      'daily',
      '--timezone',
      'UTC',
      '--format',
      'json',
    ])
    const setParsed = parseJsonOutput(setResult.stdout) as { preset: string | null; timezone: string; enabled: boolean }
    expect(setResult.exitCode).toBe(undefined)
    expect(setParsed.preset).toBe('daily')
    expect(setParsed.timezone).toBe('UTC')
    expect(setParsed.enabled).toBe(true)

    const showResult = await invokeCli(['schedule', 'show', 'test-proj', '--format', 'json'])
    const showParsed = parseJsonOutput(showResult.stdout) as { preset: string | null }
    expect(showParsed.preset).toBe('daily')

    const disableResult = await invokeCli(['schedule', 'disable', 'test-proj', '--format', 'json'])
    const disableParsed = parseJsonOutput(disableResult.stdout) as { enabled: boolean }
    expect(disableParsed.enabled).toBe(false)

    const enableResult = await invokeCli(['schedule', 'enable', 'test-proj', '--format', 'json'])
    const enableParsed = parseJsonOutput(enableResult.stdout) as { enabled: boolean }
    expect(enableParsed.enabled).toBe(true)

    const removeResult = await invokeCli(['schedule', 'remove', 'test-proj', '--format', 'json'])
    const removeParsed = parseJsonOutput(removeResult.stdout) as { project: string; removed: boolean }
    expect(removeParsed.project).toBe('test-proj')
    expect(removeParsed.removed).toBe(true)
  })

  it('changes refresh schedule timing while keeping each paused schedule paused', async ({ onTestFinished }) => {
    const forward = globalThis.fetch
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (!(input instanceof Request) || input.method !== 'PUT') return forward(input, init)
      // A 7.172.0 server defaults omitted enabled to true, including on edits.
      const body = await input.clone().json() as Record<string, unknown>
      return forward(input, { body: JSON.stringify({ enabled: true, ...body }) })
    })
    onTestFinished(() => { spy.mockRestore() })
    for (const kind of [...refreshKinds, SchedulableRunKinds['data-refresh']]) {
      const previous = await client.putSchedule('test-proj', { kind, preset: 'daily', timezone: 'America/New_York', enabled: false })
      const result = await invokeCli(['schedule', 'set', 'test-proj', '--kind', kind, '--preset', 'weekly', '--format', 'json'])

      expect(result.exitCode, kind).toBeUndefined()
      expect(parseJsonOutput(result.stdout), kind).toMatchObject({
        id: previous.id, kind, preset: 'weekly', timezone: 'America/New_York', enabled: false, nextRunAt: null,
      })
    }
  })

  it('preserves a refresh schedule created by another writer after the CLI reads an empty slot', async () => {
    const kind = SchedulableRunKinds['gbp-sync']
    const args = ['schedule', 'set', 'test-proj', '--kind', kind, '--preset', 'weekly', '--format', 'json']
    const forward = globalThis.fetch
    const requestSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const response = await forward(input, init)
      if (input instanceof Request && input.method === 'GET' && new URL(input.url).pathname === '/api/v1/projects/test-proj/schedule') {
        expect(response.status).toBe(404)
        await client.putSchedule('test-proj', { kind, preset: 'daily', enabled: false })
      }
      return response
    })
    const result = await invokeCli(args).finally(() => requestSpy.mockRestore())
    const winner = await client.getSchedule('test-proj', kind)

    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: {
        code: 'SCHEDULE_VERSION_CONFLICT',
        details: { expectedUpdatedAt: null, actualUpdatedAt: winner.updatedAt },
      },
    })
    expect(winner).toMatchObject({ preset: 'daily', enabled: false })

    await client.deleteSchedule('test-proj', kind, winner.updatedAt)
    const created = await invokeCli(args)
    expect(created.exitCode).toBeUndefined()
    expect(parseJsonOutput(created.stdout)).toMatchObject({ kind, preset: 'weekly', enabled: true })
  })

  it('aborts the refresh schedule edit when the current state cannot be read', async () => {
    const kind = SchedulableRunKinds['ads-sync']
    const args = ['schedule', 'set', 'test-proj', '--kind', kind, '--preset', 'weekly', '--format', 'json']
    const before = await client.putSchedule('test-proj', { kind, preset: 'daily', enabled: false })
    const forward = globalThis.fetch
    const requestSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (input instanceof Request && input.method === 'GET' && new URL(input.url).pathname === '/api/v1/projects/test-proj/schedule') {
        return Response.json({ error: { code: 'INTERNAL_ERROR', message: 'Schedule read unavailable' } }, { status: 500 })
      }
      return forward(input, init)
    })
    const failed = await invokeCli(args).finally(() => requestSpy.mockRestore())

    expect(failed.exitCode).toBe(2)
    expect(JSON.parse(failed.stderr)).toMatchObject({
      error: { code: 'INTERNAL_ERROR', message: 'Schedule read unavailable' },
    })
    expect(await client.getSchedule('test-proj', kind)).toEqual(before)

    const saved = await invokeCli(args)
    expect(saved.exitCode).toBeUndefined()
    expect(parseJsonOutput(saved.stdout)).toMatchObject({ kind, preset: 'weekly', enabled: false })
  })

  it('clears each schedule finding with the command the doctor prints, run through a shell', async () => {
    // A name a shell splits. Its GA4 connection is in the server's config.
    const { id: projectId } = await client.putProject('acme site', { displayName: 'Acme', canonicalDomain: 'acme.example', country: 'US', language: 'en' })
    const connectCloudRun = () => db.insert(trafficSources).values({
      id: 'cloud-run', projectId, sourceType: 'cloud-run', displayName: 'Cloud Run', status: 'connected', lastSyncedAt: at,
      configJson: { gcpProjectId: 'acme-gcp', serviceName: null, location: null, authMode: 'service-account' }, createdAt: at, updatedAt: at,
    }).run()
    type Row = Partial<typeof schedules.$inferSelect> & { kind: SchedulableRunKind }
    const store = (rows: readonly Row[]) => {
      for (const table of [schedules, integrationSchedules]) db.delete(table).run()
      for (const row of rows) {
        // An integration job keeps its state in integrationEnabled, and enabled off for older schedulers.
        const integration = isIndependentRefreshKind(row.kind)
        db.insert(scheduleTableForKind(row.kind)).values({
          id: row.kind, projectId, cronExpr: '', timezone: 'UTC', providers: [], sourceId: row.kind === 'traffic-sync' ? 'cloud-run' : null, createdAt: at, updatedAt: at,
          ...row, enabled: !integration && row.enabled !== false, integrationEnabled: integration ? row.enabled !== false : null,
        }).run()
      }
    }
    const rows = () => db.select().from(allSchedules).orderBy(allSchedules.kind).all().map(row => ({ ...row, enabled: isScheduleEnabled(row) }))
    const grade = async (check: string) => (await client.runDoctor({ project: 'acme site', checkIds: [check] })).checks[0]!
    /** The commands a text prints, each as the words a shell makes of it. */
    const commands = (text: string) => [...text.matchAll(/`canonry ([^`]+)`/g)].map(match =>
      execFileSync('sh', ['-c', `printf '%s\\n' ${match[1]}`], { encoding: 'utf8' }).trimEnd().split('\n'))
    const run = async (words: string[]) => {
      const result = await invokeCli(words)
      expect(result.exitCode, `${words.join(' ')}\n${result.stderr}`).toBeUndefined()
      return result
    }

    const recurrence = { everyDays: 2, startDate: '2026-11-01', time: '09:00' }
    const timers = 'schedules.cron.runnable'
    // Here setting a schedule again and stopping it are two choices, so each runs on the row as it was stored.
    // Nothing is connected for the traffic-sync row to pull, and the route refuses to set or pause it. Nor does it pause an empty cron.
    // The doctor row's cron never runs in UTC either, so its fix needs a new timing and a new zone.
    const choices: Array<{ stored: Row; set?: Omit<Row, 'kind'>; stopped: Omit<Row, 'kind'> | null }> = [
      { stored: { kind: 'answer-visibility', cronExpr: '5/15 * * * *', providers: ['gemini'] }, set: { preset: 'weekly', enabled: true, providers: ['gemini'] }, stopped: { cronExpr: '5/15 * * * *', enabled: false } },
      { stored: { kind: 'backlinks-sync', cronExpr: '0 3 * * *', timezone: 'Not/AZone' }, set: { cronExpr: '0 3 * * *', timezone: 'UTC' }, stopped: null },
      { stored: { kind: 'site-audit', recurrence, timezone: 'Not/AZone' }, set: { recurrence, timezone: 'UTC' }, stopped: null },
      { stored: { kind: 'gsc-sync', recurrence: { ...recurrence, weekday: 1 } as CalendarRecurrence }, set: { preset: 'daily', recurrence: null, enabled: true }, stopped: null },
      { stored: { kind: 'traffic-sync', cronExpr: '5/15 * * * *', sourceId: 'gone' }, stopped: null },
      { stored: { kind: 'doctor', cronExpr: '0 0 1-7 * 1#5', timezone: 'Not/AZone' }, set: { preset: 'daily', timezone: 'UTC', enabled: true }, stopped: null },
      { stored: { kind: 'bing-sync', cronExpr: '' }, set: { preset: 'daily', enabled: true }, stopped: null },
    ]
    for (const { stored, set, stopped } of choices) {
      store([stored])
      const broken = await grade(timers)
      expect(broken.code, stored.kind).toBe('schedules.cron.unrunnable')
      const printed = commands(broken.remediation!)
      expect(printed.map(words => words[1]), broken.remediation!).toEqual([...(set ? ['set'] : []), stopped ? 'disable' : 'remove'])
      expect(commands(broken.alert!.next!), stored.kind).toEqual(printed.slice(0, 1))
      for (const [index, after] of [...(set ? [set] : []), stopped].entries()) {
        store([stored])
        await run(printed[index]!)
        expect((await grade(timers)).code, printed[index]!.join(' ')).toBe(after?.enabled === false || !after ? 'schedules.cron.none' : 'schedules.cron.ok')
        expect(rows(), printed[index]!.join(' ')).toEqual(after ? [expect.objectContaining({ kind: stored.kind, ...after })] : [])
      }
      // Run late, from an old alert, setting it again turns nothing back on: the schedule is paused or gone by now.
      if (!set) continue
      const left = rows()
      const late = await invokeCli([...printed[0]!, '--format', 'json'])
      expect([late.exitCode, JSON.parse(late.stderr)], stored.kind).toEqual([1, { error: expect.objectContaining({ code: 'SCHEDULE_VERSION_CONFLICT' }) }])
      expect(rows(), stored.kind).toEqual(left)
    }
    // For several, the alert names the doctor command that prints every fix.
    store(choices.map(choice => choice.stored))
    const several = await grade(timers)
    const [doctor, ...others] = commands(several.alert!.next!)
    expect(others).toEqual([])
    const report = JSON.parse((await run([...doctor!, '--format', 'json'])).stdout) as { checks: Array<{ id: string; remediation: string }> }
    expect(report.checks.map(check => [check.id, check.remediation])).toEqual([[timers, several.remediation]])

    connectCloudRun()
    const traffic = 'traffic.source.sync-schedule'
    const refresh = 'data-refresh.schedule'
    // The CLI resends each stored setting a command leaves out, so an unknown zone survives a fix that does not name one.
    const cases: Array<{ check: string; stored: Row[]; finding: string; cleared?: string; after: Row[] }> = [
      { check: traffic, stored: [], finding: 'missing', after: [{ kind: 'traffic-sync', cronExpr: '*/30 * * * *', sourceId: 'cloud-run' }] },
      { check: traffic, stored: [{ kind: 'traffic-sync', cronExpr: '*/30 * * * *', timezone: 'Not/AZone' }], finding: 'invalid', after: [{ kind: 'traffic-sync', timezone: 'UTC' }] },
      { check: traffic, stored: [{ kind: 'traffic-sync', cronExpr: '*/15 * * * *', timezone: '-03:00', sourceId: 'archived' }], finding: 'other-source', after: [{ kind: 'traffic-sync', cronExpr: '*/15 * * * *', timezone: '-03:00', sourceId: 'cloud-run' }] },
      { check: traffic, stored: [{ kind: 'traffic-sync', timezone: 'America/New_York', recurrence, sourceId: 'archived' }], finding: 'other-source', after: [{ kind: 'traffic-sync', timezone: 'America/New_York', recurrence, sourceId: 'cloud-run' }] },
      { check: traffic, stored: [{ kind: 'traffic-sync', recurrence, enabled: false }], finding: 'disabled', after: [{ kind: 'traffic-sync', recurrence, enabled: true }] },
      // The scheduler runs a day name, but the route refuses to save it again.
      { check: traffic, stored: [{ kind: 'traffic-sync', cronExpr: '0 0 * * MON', enabled: false }], finding: 'disabled', after: [{ kind: 'traffic-sync', cronExpr: '*/30 * * * *', enabled: true }] },
      { check: refresh, stored: [], finding: 'missing', after: [{ kind: 'data-refresh', preset: 'daily', enabled: true }] },
      { check: refresh, stored: [{ kind: 'data-refresh', cronExpr: '30 12 * * *', enabled: false }], finding: 'disabled', after: [{ kind: 'data-refresh', cronExpr: '30 12 * * *', enabled: true }] },
      { check: refresh, stored: [{ kind: 'data-refresh', cronExpr: '30 12 * * *', timezone: 'Not/AZone', enabled: false }], finding: 'disabled', after: [{ kind: 'data-refresh', preset: 'daily', timezone: 'UTC', enabled: true }] },
      // Somebody turned Business Profile off, so GA4 gets a schedule of its own and that one stays off.
      { check: refresh, stored: [{ kind: 'gbp-sync', cronExpr: '0 6 * * *', enabled: false }], finding: 'missing', cleared: 'skipped', after: [{ kind: 'ga-sync', preset: 'daily', enabled: true }, { kind: 'gbp-sync', cronExpr: '0 6 * * *', enabled: false }] },
      // The same with a combined refresh that never runs: repairing it would start Business Profile again, so it goes.
      { check: refresh, stored: [{ kind: 'gbp-sync', cronExpr: '0 6 * * *', enabled: false }, { kind: 'data-refresh', cronExpr: '30 12 * * *', timezone: 'Not/AZone' }], finding: 'invalid', cleared: 'skipped', after: [{ kind: 'ga-sync', preset: 'daily', enabled: true }, { kind: 'gbp-sync', cronExpr: '0 6 * * *', enabled: false }] },
      { check: refresh, stored: [{ kind: 'data-refresh', cronExpr: '5/15 * * * *', timezone: 'Not/AZone' }], finding: 'invalid', after: [{ kind: 'data-refresh', preset: 'daily', timezone: 'UTC', enabled: true }] },
      { check: refresh, stored: [{ kind: 'ga-sync', cronExpr: '5/15 * * * *', timezone: 'Not/AZone', enabled: false }], finding: 'own-schedules', cleared: 'skipped', after: [{ kind: 'ga-sync', preset: 'daily', timezone: 'UTC', enabled: true }] },
      // Paused, GA4 is back in a combined refresh that never runs. Its own schedule takes over before that one goes.
      { check: timers, stored: [{ kind: 'ga-sync', cronExpr: '0 6 * * *', enabled: false }, { kind: 'data-refresh', cronExpr: '30 12 * * *', timezone: 'Not/AZone' }], finding: 'unrunnable', after: [{ kind: 'ga-sync', cronExpr: '0 6 * * *', enabled: true }] },
    ]
    for (const { check, stored, finding, cleared = 'ok', after } of cases) {
      store(stored)
      const broken = await grade(check)
      expect(broken.code.endsWith(`.${finding}`), broken.code).toBe(true)
      const printed = commands(broken.remediation ?? '')
      expect(printed.length, broken.remediation ?? finding).toBeGreaterThan(0)
      for (const words of printed) await run(words)
      const fixed = await grade(check)
      expect([fixed.status, fixed.remediation ?? null], broken.remediation!).toEqual([cleared, null])
      expect(rows(), broken.remediation!).toEqual(after.map(row => expect.objectContaining(row)))
    }
  })
})
