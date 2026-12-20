import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as google from '@canonry/canonry-integration-google'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys,
  gbpLocations,
  projects,
  queries,
  queryBasketVersions,
  runs,
  schedules,
} from '@canonry/canonry-db'

import { createServer, waitForServerRuntimeStartup } from '../src/server.js'
import { Scheduler } from '../src/scheduler.js'

const tempDirs: string[] = []

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-listen-lifecycle-'))
  tempDirs.push(dir)
  const database = path.join(dir, 'data.db')
  const db = createTestDatabase(database)
  const now = new Date().toISOString()
  const projectId = crypto.randomUUID()
  const apiKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
  db.insert(projects).values({
    id: projectId,
    name: 'existing',
    displayName: 'Existing',
    canonicalDomain: 'existing.example',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()
  db.insert(queries).values({
    id: crypto.randomUUID(),
    projectId,
    query: 'existing query',
    createdAt: now,
  }).run()
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name: 'default',
    keyHash: crypto.createHash('sha256').update(apiKey).digest('hex'),
    keyPrefix: apiKey.slice(0, 9),
    scopes: ['*'],
    createdAt: now,
  }).run()
  return { db, database, projectId, apiKey }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('server listen lifecycle', () => {
  it.each(['current', 'superseded', 'edited', 'disabled', 'reconnected', 'deselected', 'unmarked', 'running', 'started', 'finished', 'cancelled'])(
    'recovers only an untouched, never-started calendar GBP run after bind (%s)', async (state) => {
      const { db, database, projectId, apiKey } = fixture()
      const due = new Date(Date.now() - 3_600_000).toISOString()
      const grant = {
        grantId: 'original', domain: 'existing.example', connectionType: 'gbp' as const,
        accessToken: 'expired', refreshToken: 'refresh', tokenExpiresAt: due, createdAt: due, updatedAt: due,
      }
      const config = {
        apiUrl: 'http://127.0.0.1:0', database, apiKey, providers: {},
        google: { clientId: 'client', clientSecret: 'secret', connections: [grant] },
      }
      db.insert(gbpLocations).values({
        id: 'loc', projectId, accountName: 'accounts/1', locationName: 'locations/1',
        displayName: 'Downtown', selected: true, createdAt: due, updatedAt: due,
      }).run()
      db.insert(schedules).values({
        id: 'gbp', projectId, kind: 'gbp-sync', cronExpr: '', nextRunAt: due, createdAt: due, updatedAt: due,
        recurrence: { everyDays: 14, startDate: due.slice(0, 10), time: due.slice(11, 16) },
      }).run()
      const refresh = vi.spyOn(google, 'refreshAccessToken').mockRejectedValue(new Error('provider offline'))
      const boot = async () => {
        const app = await createServer({ config, db, logger: false })
        try {
          await app.listen({ host: '127.0.0.1', port: 0 })
          await waitForServerRuntimeStartup(app)
        } finally { await app.close() }
      }
      try {
        // Abort the worker claim after the real schedule transaction commits.
        db.$client.exec(`CREATE TEMP TRIGGER stop_worker BEFORE UPDATE OF status ON runs
          WHEN NEW.kind = 'gbp-sync' AND NEW.status = 'running' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`)
        await boot()
        db.$client.exec('DROP TRIGGER stop_worker')
        const queued = db.select().from(runs).get()!
        expect(queued).toMatchObject({ status: 'queued', startedAt: null, trigger: 'scheduled' })
        expect(refresh).not.toHaveBeenCalled()
        // A bundled data refresh can queue the same kind at the same instant.
        if (state === 'current') db.insert(runs).values({ ...queued, id: 'sibling' }).run()
        if (state === 'edited') db.update(schedules).set({ updatedAt: due }).where(eq(schedules.id, 'gbp')).run()
        if (state === 'disabled') db.$client.exec("UPDATE schedules SET enabled = 0, recurrence = 'invalid' WHERE id = 'gbp'")
        if (state === 'reconnected') grant.grantId = 'replacement'
        if (state === 'deselected') db.update(gbpLocations).set({ selected: false }).run()
        if (state === 'unmarked') db.update(schedules).set({ calendarDispatch: null }).run()
        if (state === 'running') db.update(runs).set({ status: 'running', startedAt: due }).run()
        if (state === 'started') db.update(runs).set({ startedAt: due }).run()
        if (state === 'finished') db.update(runs).set({ finishedAt: due }).run()
        if (state === 'cancelled') db.update(runs).set({ status: 'cancelled', finishedAt: due }).run()
        if (state === 'superseded') {
          const next = db.select().from(schedules).where(eq(schedules.id, 'gbp')).get()!.nextRunAt!
          vi.useFakeTimers({ toFake: ['Date'] })
          vi.setSystemTime(Date.parse(next) + 1000)
        }
        await boot()
        if (state === 'current') await boot()
        const rows = db.select().from(runs).all()
        const stale = 'Server restarted while run was in progress'
        const attempted = expect.stringContaining('provider offline')
        const other = state === 'current' || state === 'superseded'
        expect(refresh).toHaveBeenCalledTimes(other ? 1 : 0)
        expect(rows).toHaveLength(other ? 2 : 1)
        expect(rows.find(row => row.id === queued.id)).toMatchObject({
          status: state === 'cancelled' ? 'cancelled' : 'failed',
          error: state === 'current' ? attempted : state === 'cancelled' ? null : stale,
        })
        if (other) expect(rows.find(row => row.id !== queued.id)).toMatchObject({
          status: 'failed', error: state === 'current' ? stale : attempted,
        })
      } finally {
        vi.useRealTimers()
        refresh.mockRestore()
        db.$client.close()
      }
    },
  )

  it('does not seed schedules or query baskets when the bind fails', async () => {
    const { db, database, apiKey } = fixture()
    const blocker = net.createServer()
    await new Promise<void>((resolve, reject) => {
      blocker.once('error', reject)
      blocker.listen(0, '127.0.0.1', resolve)
    })
    const address = blocker.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP address')

    const app = await createServer({
      config: { apiUrl: 'http://127.0.0.1:4100', database, apiKey, providers: {} },
      db,
      logger: false,
    })
    try {
      await expect(app.listen({ host: '127.0.0.1', port: address.port })).rejects.toThrow(/EADDRINUSE/)
      expect(db.select().from(schedules).all()).toHaveLength(0)
      expect(db.select().from(queryBasketVersions).all()).toHaveLength(0)
    } finally {
      await app.close()
      await new Promise<void>((resolve, reject) => blocker.close(err => err ? reject(err) : resolve()))
    }
  })

  it('reconciles after listen and seeds each new project when it is created', async () => {
    const { db, database, projectId, apiKey } = fixture()
    const app = await createServer({
      config: { apiUrl: 'http://127.0.0.1:4100', database, apiKey, providers: {} },
      db,
      logger: false,
    })
    try {
      await app.listen({ host: '127.0.0.1', port: 0 })
      await waitForServerRuntimeStartup(app)
      expect(db.select().from(schedules).where(eq(schedules.projectId, projectId)).all()).toHaveLength(1)
      expect(db.select().from(queryBasketVersions).where(eq(queryBasketVersions.projectId, projectId)).all()).toHaveLength(1)

      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          name: 'new-project',
          displayName: 'New project',
          canonicalDomain: 'new.example',
          country: 'US',
          language: 'en',
        },
      })
      expect(created.statusCode).toBe(201)
      const createdProject = db.select().from(projects).where(eq(projects.name, 'new-project')).get()!
      expect(db.select().from(schedules).where(eq(schedules.projectId, createdProject.id)).all()).toHaveLength(1)

      const applied = await app.inject({
        method: 'POST',
        url: '/api/v1/apply',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          apiVersion: 'canonry/v1',
          kind: 'Project',
          metadata: { name: 'applied-project' },
          spec: {
            displayName: 'Applied project',
            canonicalDomain: 'applied.example',
            country: 'US',
            language: 'en',
            notifications: [{
              channel: 'webhook',
              url: 'http://127.0.0.1/hook',
              events: ['run.completed'],
            }],
          },
        },
      })
      expect(applied.statusCode).toBe(200)
      const appliedProject = db.select().from(projects).where(eq(projects.name, 'applied-project')).get()!
      expect(db.select().from(schedules).where(eq(schedules.projectId, appliedProject.id)).all()).toHaveLength(1)
    } finally {
      await app.close()
    }
  })

  it('exposes critical post-bind runtime startup failures to the serve lifecycle', async () => {
    const { db, database, apiKey } = fixture()
    const start = vi.spyOn(Scheduler.prototype, 'start').mockImplementationOnce(() => {
      throw new Error('scheduler startup failed')
    })
    const app = await createServer({
      config: { apiUrl: 'http://127.0.0.1:4100', database, apiKey, providers: {} },
      db,
      logger: false,
    })
    try {
      await app.listen({ host: '127.0.0.1', port: 0 })
      await expect(waitForServerRuntimeStartup(app)).rejects.toThrow('scheduler startup failed')
      expect(db.select().from(schedules).all()).toHaveLength(0)
      expect(db.select().from(queryBasketVersions).all()).toHaveLength(0)
    } finally {
      start.mockRestore()
      await app.close()
    }
  })
})
