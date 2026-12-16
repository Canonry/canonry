import { afterEach, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { apiRoutes } from '@canonry/canonry-api-routes'
import { createClient, migrate, projects, schedules } from '@canonry/canonry-db'
import { invokeCli } from './cli-test-utils.js'

// schedules.cron.runnable prints a command that stops a schedule the scheduler
// cannot run. This runs it as printed, through the CLI and a listening server,
// against the stored row, and expects the check to stop warning. `schedule
// disable` resends the stored timezone, which the route refuses when the
// scheduler does not know it, so the check offers `schedule remove` for that.

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllEnvs()
  process.exitCode = 0
})

const STORED_AT = '2026-11-22T15:00:00.000Z'

async function setup(kind: string, cronExpr: string, timezone: string) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cnry-schedule-stop-'))
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const database = path.join(tmp, 'data.db')
  const db = createClient(database)
  migrate(db)
  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId, name: 'demo', displayName: 'Demo', canonicalDomain: 'acme.example',
    country: 'US', language: 'en', providers: [], createdAt: STORED_AT, updatedAt: STORED_AT,
  }).run()
  // Written directly: the schedule route refuses this timing now.
  db.insert(schedules).values({
    id: crypto.randomUUID(), projectId, kind, cronExpr, timezone, recurrence: null,
    enabled: true, enabledAt: STORED_AT, providers: [], createdAt: STORED_AT, updatedAt: STORED_AT,
  }).run()

  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  cleanups.push(() => app.close())
  await app.listen({ port: 0, host: '127.0.0.1' })
  const { port } = app.server.address() as AddressInfo
  fs.writeFileSync(path.join(tmp, 'config.yaml'), `apiUrl: http://127.0.0.1:${port}\ndatabase: ${database}\napiKey: cnry_schedule_stop\nproviders: {}\n`)
  vi.stubEnv('CANONRY_CONFIG_DIR', tmp)
  vi.stubEnv('CANONRY_BASE_PATH', '')
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')

  return async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/doctor?check=schedules.cron.runnable' })
    expect(res.statusCode, res.payload).toBe(200)
    const [check] = (res.json() as { checks: Array<{ status: string; code: string; remediation?: string }> }).checks
    return check!
  }
}

it.each([
  { finding: 'a cron the scheduler cannot read', kind: 'gbp-sync', cron: '5/15 * * * *', timezone: 'UTC', prints: 'canonry schedule disable demo --kind gbp-sync' },
  { finding: 'a cron in a timezone the scheduler does not know', kind: 'backlinks-sync', cron: '0 3 * * *', timezone: 'Mars/Olympus_Mons', prints: 'canonry schedule remove demo --kind backlinks-sync' },
])('the printed way to stop $finding stops it', async ({ kind, cron, timezone, prints }) => {
  const grade = await setup(kind, cron, timezone)
  const before = await grade()
  expect(`${before.status} ${before.code}`).toBe('warn schedules.cron.unrunnable')
  // The one command with nothing to fill in.
  const ready = [...(before.remediation ?? '').matchAll(/`(canonry [^`<]+)`/g)].map(match => match[1]!)
  expect(ready).toEqual([prints])

  const result = await invokeCli(prints.split(' ').slice(1))
  expect(result.exitCode, `${prints}\n${result.stderr}`).toBeUndefined()

  const after = await grade()
  expect(`${after.status} ${after.code}`).toBe('skipped schedules.cron.none')
})

it('cannot pause a schedule stored in a timezone the scheduler does not know, which is why the check removes it', async () => {
  const grade = await setup('backlinks-sync', '0 3 * * *', 'Mars/Olympus_Mons')
  const result = await invokeCli(['schedule', 'disable', 'demo', '--kind', 'backlinks-sync', '--format', 'json'])
  expect(result.exitCode).toBe(1)
  expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: 'Invalid timezone: Mars/Olympus_Mons' } })
  const after = await grade()
  expect(`${after.status} ${after.code}`).toBe('warn schedules.cron.unrunnable')
})
