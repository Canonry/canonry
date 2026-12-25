import * as reporting from '../src/install-state-telemetry.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { type DatabaseClient } from '@canonry/canonry-db'
import type { CanonryConfig } from '../src/config.js'

// The server owns the daily `install.state` loop: it starts once the listener
// is live, stops with the server, and never runs for an embedded read-only render.

const installState = { start: vi.fn(), stop: vi.fn() }
const { createServer, waitForServerRuntimeStartup } = await import('../src/server.js')

beforeEach(() => {
  installState.start.mockReset().mockReturnValue(installState.stop)
  installState.stop.mockReset()
  const spy = vi.spyOn(reporting, 'startInstallStateTelemetry').mockImplementation(installState.start)
  return () => { spy.mockRestore() }
})

async function listening(extra: Partial<CanonryConfig> = {}): Promise<{ app: Awaited<ReturnType<typeof createServer>>; db: DatabaseClient; config: CanonryConfig }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-install-state-server-'))
  const database = path.join(dir, 'test.db')
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }))
  const db = createTestDatabase(database)
  onTestFinished(() => { db.$client.close() })
  const config: CanonryConfig = { apiUrl: 'http://localhost:4100', database, apiKey: `cnry_${crypto.randomBytes(16).toString('hex')}`, providers: {}, ...extra }
  const app = await createServer({ config, db, logger: false })
  onTestFinished(() => app.close())
  return { app, db, config }
}

it('starts the daily report once the listener is live, and stops it when the server closes', async () => {
  const { app, db, config } = await listening()
  expect(installState.start).not.toHaveBeenCalled()

  await app.listen({ host: '127.0.0.1', port: 0 })
  await waitForServerRuntimeStartup(app)
  expect(installState.start).toHaveBeenCalledExactlyOnceWith({ db, config, agentEnabled: true, isBacklinksInstalled: expect.any(Function) })
  expect(installState.stop).not.toHaveBeenCalled()

  await app.close()
  expect(installState.stop).toHaveBeenCalledTimes(1)
})

it('never starts it for an embedded read-only render', async () => {
  const { app } = await listening({ embed: { enabled: true } })
  await app.listen({ host: '127.0.0.1', port: 0 })
  await waitForServerRuntimeStartup(app)
  expect(installState.start).not.toHaveBeenCalled()
})
