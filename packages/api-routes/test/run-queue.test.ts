import { describe, it, expect, onTestFinished } from 'vitest'
import { createClient, migrate, projects, runs, schedules, type DatabaseClient } from '@canonry/canonry-db'
import { eq } from 'drizzle-orm'
import { RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { queueRunIfProjectIdle, type QueueRunParams } from '../src/run-queue.js'

const projectId = 'proj_1'

function seedProject(db: DatabaseClient, id: string, name: string) {
  const now = new Date().toISOString()
  db.insert(projects).values({
    id,
    name,
    displayName: name,
    canonicalDomain: `${name}.com`,
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()
}

function projectDb() {
  const db = createClient(':memory:')
  onTestFinished(() => { db.$client.close() })
  migrate(db)
  seedProject(db, projectId, 'test-project')
  return db
}

function enqueue(db: DatabaseClient, params: QueueRunParams = { projectId }, context = params.projectId) {
  const result = queueRunIfProjectIdle(db, params)
  if (!('runId' in result)) throw new Error(`Expected a queued run for ${context}, got ${JSON.stringify(result)}`)
  expect(result.conflict, context).toBe(false)
  expect(result.runId, context).toBeTruthy()
  return result.runId
}

describe('queueRunIfProjectIdle', () => {
  it.each([RunStatuses.queued, RunStatuses.running])('admits a sweep alongside every %s kind and identifies each duplicate', (status) => {
    const db = projectDb()
    const siblings = Object.values(RunKinds)
      .filter(kind => kind !== RunKinds['answer-visibility'])
      .map(kind => ({ id: `active-${kind}`, projectId, kind, status, createdAt: new Date().toISOString() }))
    db.insert(runs).values(siblings).run()

    const sweepId = enqueue(db)
    expect(queueRunIfProjectIdle(db, { projectId })).toEqual({ conflict: true, activeRunId: sweepId })
    for (const { id, kind } of siblings) {
      expect(queueRunIfProjectIdle(db, { projectId, kind }), kind).toEqual({ conflict: true, activeRunId: id })
    }

    const stored = db.select({ id: runs.id, kind: runs.kind, status: runs.status }).from(runs).all()
    expect(stored).toHaveLength(siblings.length + 1)
    expect(stored).toContainEqual({ id: sweepId, kind: RunKinds['answer-visibility'], status: RunStatuses.queued })
    for (const { id, kind } of siblings) expect(stored, kind).toContainEqual({ id, kind, status })
  })

  it('queues one sweep with the defaults and returns its ID on a duplicate request', () => {
    const db = projectDb()
    const id = enqueue(db)
    const queued = db.select().from(runs).all()
    expect(queued).toMatchObject([{
      id, projectId, kind: RunKinds['answer-visibility'], status: RunStatuses.queued,
      trigger: RunTriggers.manual, location: null,
    }])
    expect(queued[0]!.createdAt).toBeTruthy()
    expect(queueRunIfProjectIdle(db, { projectId })).toEqual({ conflict: true, activeRunId: id })
    expect(db.select().from(runs).all()).toEqual(queued)
  })

  it('keeps the queued scheduled run when a manual sweep conflicts', () => {
    const db = projectDb()
    const id = enqueue(db, { projectId, trigger: RunTriggers.scheduled })
    expect(queueRunIfProjectIdle(db, { projectId, trigger: RunTriggers.manual }))
      .toEqual({ conflict: true, activeRunId: id })
    expect(db.select().from(runs).all()).toMatchObject([{ id, projectId, trigger: RunTriggers.scheduled }])
  })

  it('reports the running sweep as the blocker', () => {
    const db = projectDb()
    const id = enqueue(db)
    db.update(runs).set({ status: RunStatuses.running }).where(eq(runs.id, id)).run()
    expect(queueRunIfProjectIdle(db, { projectId })).toEqual({ conflict: true, activeRunId: id })
  })

  it('releases the lock after each terminal status and retains the finished runs', () => {
    const db = projectDb()
    const terminal = [RunStatuses.completed, RunStatuses.cancelled, RunStatuses.failed, RunStatuses.partial]
    let id = enqueue(db)
    for (const status of terminal) {
      db.update(runs).set({ status, finishedAt: new Date().toISOString() }).where(eq(runs.id, id)).run()
      const nextId = enqueue(db, { projectId }, `a sweep after ${status}`)
      expect(nextId, status).not.toBe(id)
      expect(db.select().from(runs).where(eq(runs.id, id)).get()?.status, id).toBe(status)
      id = nextId
    }
    expect(db.select().from(runs).all()).toHaveLength(terminal.length + 1)
    expect(db.select().from(runs).where(eq(runs.id, id)).get()?.status).toBe(RunStatuses.queued)
  })

  it('isolates run queues between different projects', () => {
    const db = projectDb()
    seedProject(db, 'proj_2', 'project-b')
    const first = enqueue(db)
    expect(enqueue(db, { projectId: 'proj_2' })).not.toBe(first)
    expect(queueRunIfProjectIdle(db, { projectId })).toEqual({ conflict: true, activeRunId: first })
  })

  it('respects custom kind, trigger, createdAt, and location', () => {
    const db = projectDb()
    const custom = {
      projectId,
      kind: RunKinds['gsc-sync'],
      trigger: RunTriggers.scheduled,
      createdAt: '2026-03-15T12:00:00Z',
      location: 'NYC',
    }
    const id = enqueue(db, { ...custom })
    expect(db.select().from(runs).all()).toMatchObject([{ id, ...custom }])
  })

  it('rolls back a calendar occurrence claim when queue insertion fails', () => {
    const db = projectDb()
    const dueAt = '2026-09-23T04:00:00.000Z'
    db.insert(schedules).values({
      id: 'calendar', projectId, kind: RunKinds['answer-visibility'], cronExpr: '',
      recurrence: { everyDays: 14, startDate: '2026-09-23', time: '00:00' }, preset: null,
      timezone: 'America/New_York', enabled: true, providers: [], nextRunAt: dueAt,
      createdAt: dueAt, updatedAt: dueAt,
    }).run()
    db.$client.exec("CREATE TRIGGER fail_calendar_run BEFORE INSERT ON runs BEGIN SELECT RAISE(ABORT, 'queue insert failed'); END")

    expect(() => queueRunIfProjectIdle(db, {
      projectId, kind: RunKinds['answer-visibility'], trigger: RunTriggers.scheduled,
      scheduleClaim: {
        scheduleId: 'calendar', dueAt, expectedUpdatedAt: dueAt,
        nextRunAt: '2026-10-07T04:00:00.000Z',
      },
    })).toThrow('queue insert failed')
    expect(db.select().from(schedules).where(eq(schedules.id, 'calendar')).get())
      .toMatchObject({ nextRunAt: dueAt, updatedAt: dueAt })
  })
})
