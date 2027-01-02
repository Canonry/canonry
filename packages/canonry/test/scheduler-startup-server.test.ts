import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cron from 'node-cron'
import { expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, projects, schedules } from '@canonry/canonry-db'
import { createServer, waitForServerRuntimeStartup } from '../src/server.js'
import type { CanonryConfig } from '../src/config.js'

it('starts the server over a stored cron the scheduler cannot run, and keeps that schedule readable', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-scheduler-startup-'))
  const database = path.join(tmp, 'test.db')
  const db = createTestDatabase(database);
  const apiKey = 'cnry_synthetic_startup_key', now = new Date().toISOString()
  db.insert(projects).values({ id: 'project', name: 'example', displayName: 'Example', canonicalDomain: 'example.test', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  db.insert(apiKeys).values({ id: 'key', name: 'test', keyHash: crypto.createHash('sha256').update(apiKey).digest('hex'), keyPrefix: 'cnry_', scopes: ['*'], createdAt: now }).run()
  db.insert(schedules).values({ id: 'refresh', projectId: 'project', kind: 'data-refresh', cronExpr: '17 */6 * * *', timezone: 'UTC', enabled: true, providers: [], createdAt: now, updatedAt: now }).run()
  // Saved before the schedule route checked crons against the scheduler: node-cron
  // reads it but no time matches it, so its schedule() threw during startup and
  // `canonry serve` exited with every schedule unregistered.
  db.insert(schedules).values({ id: 'sweep', projectId: 'project', kind: 'answer-visibility', cronExpr: '0 0 1-7 * 1#5', timezone: 'UTC', enabled: true, providers: [], createdAt: now, updatedAt: now }).run()

  const scheduled: string[] = []
  const realSchedule = cron.schedule
  const schedule = vi.spyOn(cron, 'schedule').mockImplementation((expression, task, options) => {
    scheduled.push(expression)
    return realSchedule(expression, task, options)
  })
  const config: CanonryConfig = { apiUrl: 'http://127.0.0.1:0', database, apiKey, providers: {} }
  fs.writeFileSync(path.join(tmp, 'config.yaml'), JSON.stringify(config))
  vi.stubEnv('CANONRY_CONFIG_DIR', tmp); vi.stubEnv('DO_NOT_TRACK', '1'); vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1'); vi.stubEnv('CANONRY_AGENT_DISABLED', '1')
  const app = await createServer({ config, db, logger: false })
  try {
    await app.listen({ host: '127.0.0.1', port: 0 })
    await waitForServerRuntimeStartup(app)

    expect(scheduled).toContain('17 */6 * * *')
    expect(scheduled).not.toContain('0 0 1-7 * 1#5')
    const listed = await app.inject({ method: 'GET', url: '/api/v1/projects/example/schedules', headers: { authorization: `Bearer ${apiKey}` } })
    expect(listed.statusCode, listed.body).toBe(200)
    expect(listed.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'answer-visibility', cronExpr: '0 0 1-7 * 1#5', enabled: true }),
    ]))
  } finally { await app.close(); schedule.mockRestore(); vi.unstubAllEnvs(); db.$client.close(); fs.rmSync(tmp, { recursive: true, force: true }) }
})
