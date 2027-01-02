import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from 'vitest'
import Fastify from 'fastify'
import { createTestDatabase } from '../../db/test/fixture.js'
import { gscDailyTotals, notifications, projects, schedules } from '@canonry/canonry-db'
import { eq } from 'drizzle-orm'
import { apiRoutes } from '../src/index.js'

function buildApp(opts?: { onProjectDeleted?: (projectId: string) => void }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-export-test-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)

  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true, allowLoopbackWebhooks: true, onProjectDeleted: opts?.onProjectDeleted })

  return { app, db, tmpDir }
}

test('project export includes schedule and notifications for round-tripping', async () => {
  const { app, db, tmpDir } = buildApp()
  await app.ready()

  try {
    await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/exportable',
      payload: {
        displayName: 'Exportable',
        canonicalDomain: 'example.com',
        ownedDomains: ['docs.example.com'],
        country: 'US',
        language: 'en',
      },
    })

    await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/exportable/schedule',
      payload: {
        preset: 'daily',
        timezone: 'UTC',
        providers: ['gemini'],
      },
    })

    await app.inject({
      method: 'POST',
      url: '/api/v1/projects/exportable/notifications',
      payload: {
        channel: 'webhook',
        url: 'https://8.8.8.8/hook',
        events: ['run.completed'],
        source: 'agent',
      },
    })

    const exportRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/exportable/export',
    })

    expect(exportRes.statusCode).toBe(200)
    const body = JSON.parse(exportRes.body) as {
      spec: {
        ownedDomains: string[]
        schedule?: { preset?: string; cron?: string; timezone: string; providers: string[]; enabled: boolean }
        notifications: Array<{ id?: string; channel: string; url: string; events: string[] }>
      }
    }

    expect(body.spec.ownedDomains).toEqual(['docs.example.com'])
    expect(body.spec.schedule).toEqual({
      preset: 'daily',
      timezone: 'UTC',
      providers: ['gemini'],
      enabled: true,
    })
    const storedNotification = db.select().from(notifications).get()!
    expect(body.spec.notifications).toEqual([{
      id: storedNotification.id,
      channel: 'webhook',
      url: `redacted://8.8.8.8/${storedNotification.id}`,
      events: ['run.completed'],
    }])

    const beforeRoundTrip = db.select().from(notifications).where(eq(notifications.id, storedNotification.id)).get()!
    const applied = await app.inject({ method: 'POST', url: '/api/v1/apply', payload: body })
    expect(applied.statusCode).toBe(200)
    const afterRoundTrip = db.select().from(notifications).where(eq(notifications.id, storedNotification.id)).get()!
    expect(afterRoundTrip).toMatchObject({
      id: beforeRoundTrip.id,
      projectId: beforeRoundTrip.projectId,
      webhookSecret: beforeRoundTrip.webhookSecret,
      enabled: beforeRoundTrip.enabled,
      createdAt: beforeRoundTrip.createdAt,
      config: { url: beforeRoundTrip.config.url, source: 'agent', events: ['run.completed'] },
    })
    const listed = await app.inject({ method: 'GET', url: '/api/v1/projects/exportable/notifications' })
    expect(listed.statusCode).toBe(200)
    expect(listed.json()[0].source).toBe('agent')

    const secretExportRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/exportable/export?includeSecrets=true',
    })
    expect(secretExportRes.statusCode).toBe(200)
    expect(secretExportRes.json().spec.notifications).toEqual([{
      id: storedNotification.id,
      channel: 'webhook',
      url: 'https://8.8.8.8/hook',
      events: ['run.completed'],
    }])
    const detached = await app.inject({ method: 'DELETE', url: `/api/v1/projects/exportable/notifications/${storedNotification.id}` })
    expect(detached.statusCode).toBe(204)
    expect(db.select().from(notifications).where(eq(notifications.id, storedNotification.id)).get()).toBeUndefined()
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('project recurrence exports and applies without resuming a paused schedule', async () => {
  const { app, db, tmpDir } = buildApp()
  await app.ready()

  try {
    const applied = await app.inject({
      method: 'POST',
      url: '/api/v1/apply',
      payload: {
        apiVersion: 'canonry/v1',
        kind: 'Project',
        metadata: { name: 'recurring' },
        spec: {
          displayName: 'Recurring',
          canonicalDomain: 'recurring.example',
          country: 'US',
          language: 'en',
          schedule: {
            recurrence: { everyDays: 14, startDate: '2026-09-23', time: '00:00' },
            timezone: 'America/New_York',
            enabled: false,
          },
        },
      },
    })
    expect(applied.statusCode).toBe(200)

    const project = db.select().from(projects).where(eq(projects.name, 'recurring')).get()!
    const row = db.select().from(schedules).where(eq(schedules.projectId, project.id)).get()!
    expect(row.cronExpr).toBe('')
    expect(row.recurrence).toEqual({ everyDays: 14, startDate: '2026-09-23', time: '00:00' })
    expect(row.enabled).toBe(false)
    expect(row.nextRunAt).toBeNull()

    // Re-applying declarative timing without enabled must retain a deliberate pause.
    const reapplied = await app.inject({
      method: 'POST',
      url: '/api/v1/apply',
      payload: {
        apiVersion: 'canonry/v1',
        kind: 'Project',
        metadata: { name: 'recurring' },
        spec: {
          displayName: 'Recurring', canonicalDomain: 'recurring.example', country: 'US', language: 'en',
          schedule: { recurrence: { everyDays: 14, startDate: '2026-09-23', time: '00:00' }, timezone: 'America/New_York' },
        },
      },
    })
    expect(reapplied.statusCode).toBe(200)
    const reappliedRow = db.select().from(schedules).where(eq(schedules.projectId, project.id)).get()!
    expect(reappliedRow).toMatchObject({ enabled: false, nextRunAt: null })

    const exported = await app.inject({ method: 'GET', url: '/api/v1/projects/recurring/export' })
    expect(exported.statusCode).toBe(200)
    expect(exported.json().spec.schedule).toEqual({
      recurrence: { everyDays: 14, startDate: '2026-09-23', time: '00:00' },
      timezone: 'America/New_York',
      providers: [],
      enabled: false,
    })
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('project delete invokes onProjectDeleted callback', async () => {
  const deletedProjectIds: string[] = []
  const { app, tmpDir } = buildApp({
    onProjectDeleted: (projectId) => deletedProjectIds.push(projectId),
  })
  await app.ready()

  try {
    const createRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/to-delete',
      payload: {
        displayName: 'Delete Me',
        canonicalDomain: 'example.com',
        country: 'US',
        language: 'en',
      },
    })
    const created = JSON.parse(createRes.body) as { id: string }

    const deleteRes = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/to-delete',
    })

    expect(deleteRes.statusCode).toBe(204)
    expect(deletedProjectIds).toEqual([created.id])
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('project delete cascades gsc daily totals', async () => {
  const { app, db, tmpDir } = buildApp()
  await app.ready()

  try {
    const createRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/to-delete-gsc-totals',
      payload: {
        displayName: 'Delete GSC Totals',
        canonicalDomain: 'example.com',
        country: 'US',
        language: 'en',
      },
    })
    const created = JSON.parse(createRes.body) as { id: string }

    db.insert(gscDailyTotals).values({
      id: 'gsc-total-delete-test',
      projectId: created.id,
      date: '2026-04-30',
      clicks: 12,
      impressions: 500,
      position: '9',
      createdAt: new Date().toISOString(),
    }).run()

    const deleteRes = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/to-delete-gsc-totals',
    })

    expect(deleteRes.statusCode).toBe(204)
    expect(db.select().from(gscDailyTotals).all()).toEqual([])
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
